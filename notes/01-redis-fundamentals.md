# Redis Fundamentals — Deep Notes

## What is Redis?

Redis = **RE**mote **DI**ctionary **S**erver
- An **in-memory** data structure store
- Created by Salvatore Sanfilippo (antirez) in 2009
- Written in C, single-threaded (event loop model like Node.js)
- Open source, now maintained by Redis Ltd

## Why is Redis Fast?

1. **In-memory storage** — RAM is ~1000x faster than SSD for random reads
2. **Single-threaded** — no locking, no context switching, no thread contention
3. **Efficient data structures** — purpose-built C implementations (not generic)
4. **I/O multiplexing** — handles thousands of connections via epoll/kqueue (like Node.js)
5. **Simple protocol** — RESP (Redis Serialization Protocol) is text-based, minimal parsing

### "But single-threaded means slow, right?"
No. The bottleneck in most systems is **I/O**, not CPU. Redis uses I/O multiplexing to handle
10,000+ concurrent connections on a single thread. One thread doing pure in-memory operations
is faster than 8 threads fighting over locks.

Since Redis 6.0, I/O threads handle network read/write in parallel, but command execution
remains single-threaded — so your data is always consistent without locks.

## Redis vs Other Caching Solutions

| Solution | Type | Pros | Cons |
|----------|------|------|------|
| **Redis** | In-memory store | Rich data structures, persistence, pub/sub, scripting | Limited by RAM, needs separate server |
| **Memcached** | In-memory cache | Simple, multi-threaded, slightly faster for simple GET/SET | No data structures, no persistence, no pub/sub |
| **Node.js in-process cache** (node-cache, lru-cache) | In-process | Zero latency, no network hop | Not shared across processes/servers, lost on restart |
| **MongoDB as cache** | Disk-based DB | Already have it, unlimited size | 10-100x slower than Redis for cache operations |

### When to use what:
- **Single server, small data**: `lru-cache` in-process (simplest, fastest)
- **Multi-server or large data**: Redis (shared, persistent, feature-rich)
- **Simple GET/SET at extreme scale**: Memcached (slightly faster for simple ops)
- **Never**: MongoDB as a cache (wrong tool for the job)

## Redis Data Types — The Real Power

Unlike Memcached (strings only), Redis has **rich data structures**:

### 1. Strings
The simplest — a key maps to a value (up to 512MB).
```
SET name "Shubham"        → OK
GET name                   → "Shubham"
INCR counter               → 1 (atomic increment)
SET session:abc "{json}" EX 3600  → set with 1-hour expiry
```
**Use cases:** Caching, counters, sessions, rate limiting

### 2. Hashes
A key maps to a hash table (field-value pairs). Like a mini-document.
```
HSET user:1 name "Shubham" age 25 role "dev"
HGET user:1 name           → "Shubham"
HGETALL user:1             → {name: "Shubham", age: "25", role: "dev"}
HINCRBY user:1 age 1       → 26 (atomic increment on a field)
```
**Use cases:** Shopping carts, user profiles, object caching
**Why not just JSON string?** Hashes let you read/write individual fields without
deserializing the whole object. For a cart with 20 items, updating qty of one item
is O(1) with HINCRBY vs O(n) parse-modify-serialize with a JSON string.

### 3. Lists
Ordered collection (linked list). Fast push/pop from both ends.
```
LPUSH queue "job1" "job2"  → push to left (head)
RPOP queue                 → "job1" (pop from right/tail = FIFO queue)
LRANGE queue 0 -1          → all items
LTRIM queue 0 99           → keep only first 100 items
```
**Use cases:** Message queues, recent activity, notification lists
**Internal:** Uses quicklist (a linked list of ziplists) for memory efficiency.

### 4. Sets
Unordered collection of unique strings.
```
SADD tags:product:1 "electronics" "sale" "featured"
SMEMBERS tags:product:1    → {"electronics", "sale", "featured"}
SINTER tags:product:1 tags:product:2  → common tags
SCARD tags:product:1       → 3 (count)
```
**Use cases:** Tags, unique visitors, social graph (friends, followers)

### 5. Sorted Sets (ZSets)
Like Sets, but each member has a **score**. Auto-sorted by score.
```
ZADD leaderboard 100 "player1" 200 "player2" 150 "player3"
ZREVRANGE leaderboard 0 2 WITHSCORES  → top 3 by score (descending)
ZRANK leaderboard "player1"           → rank (0-based, ascending)
ZINCRBY leaderboard 50 "player1"      → atomically add 50 to score
```
**Use cases:** Leaderboards, rate limiting (sliding window), autocomplete, priority queues
**This is Redis's most powerful data structure** — learn it deeply.

### 6. Pub/Sub
Fire-and-forget messaging.
```
SUBSCRIBE order:updates        → listen for messages
PUBLISH order:updates "{json}" → send to all subscribers
```
**Key limitation:** No persistence. If subscriber is offline, message is lost.

### 7. Streams (Redis 5.0+)
Like Pub/Sub but **persistent** with **consumer groups**. Think Kafka-lite.
```
XADD events * type "order" data "{json}"  → append event
XREAD COUNT 5 STREAMS events 0            → read from beginning
XREADGROUP GROUP workers consumer1 COUNT 5 STREAMS events >  → consumer group
```
**Use cases:** Event sourcing, activity feeds, distributed job processing

### 8. HyperLogLog
Probabilistic data structure for counting unique elements.
```
PFADD visitors "user1" "user2" "user3" "user1"  → adds unique
PFCOUNT visitors                                  → 3 (approximate)
```
Uses only ~12KB regardless of how many elements you add. ~0.81% error rate.
**Use case:** Counting unique visitors when you need approximate count at massive scale.

### 9. Bitmaps
Bit-level operations on strings. Each bit = one boolean.
```
SETBIT active_users:2024-01-15 1001 1   → user 1001 was active
GETBIT active_users:2024-01-15 1001     → 1
BITCOUNT active_users:2024-01-15        → count of active users
BITOP AND both_days day1 day2           → users active on BOTH days
```
**Use case:** Daily active users, feature flags, bloom filters

### 10. Geospatial
Coordinates with distance queries (built on sorted sets).
```
GEOADD stores 72.8777 19.0760 "store:mumbai"
GEOSEARCH stores FROMLONLAT 72.88 19.08 BYRADIUS 5 km ASC
```
**Use case:** Store locator, delivery radius, nearby search

## Redis Persistence — "But what if it crashes?"

Redis is in-memory, but offers two persistence mechanisms:

### RDB (Redis Database Backup)
- Point-in-time snapshots at intervals (e.g., every 5 min if 100+ keys changed)
- Compact binary file, fast to load
- **Risk:** Lose data between snapshots (up to 5 min of data)

### AOF (Append-Only File)
- Logs every write operation
- Can be configured: `always` (every write), `everysec` (default), `no` (OS decides)
- Slower but more durable
- **Risk:** Larger file, slower restart

### Best practice for production:
Use **both** — RDB for fast backups + AOF with `everysec` for durability.
For our learning project, we'll use default settings (RDB).

## Key Naming Conventions

Good naming is critical. Use colons as separators:
```
entity:id                  → user:1001
entity:id:field            → user:1001:sessions
entity:action:scope:id     → ratelimit:api:user:1001
cache:entity:id            → cache:product:abc123
```

Rules:
1. Use colons `:` as separators (Redis convention, tools support it)
2. Keep keys short but readable (keys consume memory too)
3. Use prefixes for namespacing (avoid collisions between modules)
4. Never use `KEYS *` in production (blocks Redis, use `SCAN` instead)

## Connection Model

Redis uses TCP connections. Each connection is cheap (~1KB overhead).
Typical Node.js app: 1 connection per process is enough for most use cases.
For heavy workloads: connection pooling (ioredis does this automatically in cluster mode).

## TTL (Time To Live) — The Most Important Feature for Caching

```
SET key "value" EX 3600    → expire in 3600 seconds
SET key "value" PX 5000    → expire in 5000 milliseconds
EXPIRE key 3600            → set TTL on existing key
TTL key                    → seconds remaining (-1 = no expiry, -2 = doesn't exist)
PERSIST key                → remove TTL (make permanent)
```

**Critical concept:** Every cached value MUST have a TTL. Without it, your Redis
memory grows forever and eventually crashes (OOM). The only exception is data
that must persist (like feature flags or config).
