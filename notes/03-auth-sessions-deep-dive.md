# Auth & Sessions — Redis Deep Dive

## Redis Concepts Used in This Module

### 1. Strings (SET/GET) — Session Storage & OTP
```
SET session:{sessionId} {JSON userData} EX 3600
```
- Simplest Redis data type — a key maps to a value
- EX sets the TTL (Time To Live) in seconds
- After 3600 seconds, the key auto-deletes (no cleanup needed!)
- This is the foundation of ALL caching in Redis

**Why not use Hashes for sessions?**
We COULD use `HSET session:{id} name "Shubham" role "admin"`, but:
- Sessions are read as a whole unit (we rarely read just one field)
- JSON.stringify → SET → GET → JSON.parse is simpler and faster for whole-object access
- Hashes shine when you need to update individual fields (like cart items)

### 2. Sets (SADD/SISMEMBER) — Token Blacklist
```
SADD token:blacklist {jwtId}
SISMEMBER token:blacklist {jwtId}  → 1 (exists) or 0 (not exists)
```
- Sets are unordered collections of unique strings
- SISMEMBER is O(1) — checking if a token is blacklisted is instant
- We could use Strings (SET blacklist:{jti} 1 EX ttl) — works too
- Sets are better when you want to SCAN/count all blacklisted tokens

**Alternative: Sorted Sets for blacklist**
```
ZADD token:blacklist {expiryTimestamp} {jwtId}
```
Advantage: you can periodically clean up expired entries with
`ZREMRANGEBYSCORE token:blacklist -inf {now}`. But since JWTs have short
TTL and we set Redis TTL to match, auto-expiry handles cleanup for us.

### 3. TTL Strategy for Auth

| Item | TTL | Why |
|------|-----|-----|
| Access token blacklist entry | Same as JWT expiry (1h) | No need to store after token naturally expires |
| Session data | Same as refresh token (7d) | Session lasts as long as refresh token |
| OTP code | 5 minutes | Standard OTP window |
| Login attempts | 15 minutes | Sliding window for brute force protection |

**Critical insight:** Always match Redis TTL to the data's natural lifetime.
If a JWT expires in 1 hour, storing its blacklist entry for 30 days wastes memory.

### 4. INCR for Login Attempt Tracking
```
INCR login_attempts:{ip}
EXPIRE login_attempts:{ip} 900   # 15-minute window
```
- INCR is atomic — even with 100 concurrent requests, the count is accurate
- No race conditions, no locks needed
- If key doesn't exist, INCR creates it with value 1

**Why not a database counter?**
1. Speed — INCR takes ~0.1ms vs ~5ms for a MongoDB update
2. Auto-cleanup — TTL handles expiry, no cron jobs needed
3. Atomicity — INCR is guaranteed atomic, no read-modify-write race condition

### 5. Key Naming Convention for Auth
```
session:{sessionId}           → session data (JSON)
user:{userId}:sessions        → set of active session IDs for a user
token:blacklist:{jti}         → blacklisted JWT ID
otp:{identifier}              → OTP code
login_attempts:{ip}           → failed login counter
```

## Auth Flow Explained

### Registration
1. Validate input (Zod)
2. Hash password (bcryptjs)
3. Save user to MongoDB
4. Generate JWT (access token + refresh token)
5. Store session in Redis with TTL

### Login
1. Check login attempt counter in Redis
2. If locked out (>5 attempts in 15 min), reject
3. Validate credentials against MongoDB
4. On failure: INCR attempt counter
5. On success: DEL attempt counter, create session in Redis, return tokens

### Auth Middleware (every protected request)
1. Extract JWT from Authorization header
2. Verify JWT signature
3. Check if JWT ID is blacklisted in Redis (SISMEMBER or EXISTS)
4. If blacklisted, reject (token was revoked)
5. If valid, attach user data to req.user

### Logout
1. Add JWT ID to blacklist in Redis (with TTL matching token expiry)
2. Remove session from user's session set
3. Delete session data

### Token Refresh
1. Verify refresh token
2. Check if refresh token's session still exists in Redis
3. If valid: issue new access token
4. Optionally: rotate refresh token (more secure)

## Security Considerations

### Why blacklist instead of whitelist?
- **Blacklist:** Store revoked tokens. Check on every request. Small list (only logged-out tokens).
- **Whitelist:** Store valid tokens. Check on every request. Large list (every active user).
Blacklist is smaller and grows slower. A whitelist is essentially session-based auth,
which defeats the purpose of JWT's statelessness.

### Why hash passwords with bcrypt?
bcrypt is deliberately slow (~100ms to hash). This means:
- An attacker who steals your database can only try ~10 passwords/second per core
- Compare: MD5 can try ~billions/second. SHA256: ~millions/second.
- The "rounds" (salt rounds) control how slow it is. 10-12 is standard.

### Why put JWT ID (jti) in the token?
Without jti, you'd have to blacklist the entire token string (100+ characters).
With jti (a UUID), you blacklist just 36 characters. Saves Redis memory.
