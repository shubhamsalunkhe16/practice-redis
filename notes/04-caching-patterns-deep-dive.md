# Caching Patterns — The Most Important Redis Skill

## Why Caching Matters (Numbers)

Without cache — every request hits MongoDB:
- MongoDB read latency: ~2-10ms (network + disk I/O + query parsing)
- At 1000 req/sec: 1000 × 5ms = 5 seconds of total DB time per second
- MongoDB becomes the bottleneck

With Redis cache (90% hit rate):
- Redis read latency: ~0.1-0.5ms (in-memory, no disk I/O)
- 900 cache hits × 0.3ms = 270ms
- 100 cache misses × 5ms = 500ms
- Total: 770ms vs 5000ms = **6.5x improvement**
- MongoDB load drops by 90%

## Pattern 1: Cache-Aside (Lazy Loading)

The most common caching pattern. Also called "look-aside" or "lazy population".

### How it works:
```
READ:
1. Check cache for key
2. If HIT → return cached data (fast path)
3. If MISS → query database → store result in cache → return data

WRITE:
1. Update database
2. Delete cache key (invalidate)
3. Next read will re-populate cache (lazy)
```

### Why "lazy"?
Cache is only populated when someone actually reads the data. If nobody reads
product #5000, it's never cached. This is memory-efficient.

### Why DELETE on write (not UPDATE)?
If you update the cache on write, you might cache data that nobody reads.
Delete + lazy repopulation ensures you only cache data that's actually requested.

### The Stale Data Window:
Between a DB write and the next cache read, the old cached data might be served.
With a short TTL (5-10 min), this window is small and acceptable for most apps.

### Code pattern:
```javascript
async function getProduct(id) {
  // 1. Try cache
  const cached = await redis.get(`product:${id}`);
  if (cached) return JSON.parse(cached);

  // 2. Cache miss → query DB
  const product = await Product.findById(id);
  
  // 3. Store in cache with TTL
  if (product) {
    await redis.set(`product:${id}`, JSON.stringify(product), 'EX', 600);
  }
  
  return product;
}
```

## Pattern 2: Write-Through

### How it works:
```
WRITE:
1. Update database
2. Update cache immediately (SET with TTL)
3. Return response

READ:
1. Check cache → usually HIT (because writes update cache)
2. If MISS → query database → store in cache
```

### When to use:
- Data changes frequently AND is read immediately after changes
- You can't tolerate stale data (e.g., inventory counts, prices)
- Write volume is low enough that updating cache on every write is cheap

### Tradeoff vs Cache-Aside:
- Pro: No stale data window after writes
- Con: Writes are slower (DB write + cache write)
- Con: May cache data nobody reads (wastes memory)

## Pattern 3: Cache Invalidation

This isn't a standalone pattern — it's used WITH cache-aside or write-through.

### Strategy 1: TTL-based (time-based expiry)
```
SET product:123 {data} EX 600  → data expires after 10 minutes
```
- Simplest. Set it and forget it.
- Max staleness = TTL value
- No extra work on writes
- Best for: data that doesn't change often (product descriptions, categories)

### Strategy 2: Event-based (explicit invalidation)
```
// On product update:
await Product.findByIdAndUpdate(id, updates);
await redis.del(`product:${id}`);           // invalidate specific product
await redis.del(`products:list:*`);         // invalidate list caches too!
```
- Precise. Cache is always fresh after invalidation.
- More work — you must remember to invalidate in every write path
- Best for: data that changes infrequently but must be fresh when it does

### Strategy 3: Version-based
```
// On write:
await redis.incr('product:version');

// On read:
const version = await redis.get('product:version');
const cached = await redis.get(`product:${id}:v${version}`);
```
- New version = all old cache keys become orphans (expire via TTL)
- Good for bulk invalidation (new product catalog version)

## Common Caching Mistakes

### 1. Cache Stampede (Thundering Herd)
Problem: Cache expires → 1000 concurrent requests all miss → 1000 DB queries at once

Solutions:
- **Staggered TTL**: `600 + random(0, 60)` — not all keys expire at same time
- **Lock-based**: First request gets a lock, others wait for cache to be populated
- **Early refresh**: Refresh cache BEFORE it expires (using TTL check)

### 2. Caching Errors
```javascript
// BAD: Caching null/undefined
const product = await Product.findById(id);
await redis.set(key, JSON.stringify(product), 'EX', 600);
// If product is null, you cache "null" for 10 minutes
// Every request for non-existent products hits cache (good)
// But if the product is created during that 10 min, it's "not found" in cache (bad)
```
Solution: Cache null results with a SHORT TTL (30-60 seconds)

### 3. Cache Key Collisions
```javascript
// BAD:
redis.set(`products`, JSON.stringify(products));
// What if two APIs both cache "products"? They overwrite each other.

// GOOD:
redis.set(`products:list:page:1:sort:price:order:asc`, JSON.stringify(products));
// Unique key per unique query
```

### 4. Not Invalidating List Caches on Item Update
You update product #123, so you delete `product:123` from cache. Good.
But what about `products:list:page:1:sort:name`? That list still has old data!
You must invalidate list caches too. This is the hardest part of caching.

## Cache Key Naming for Products
```
product:{id}                              → single product
products:list:page:{n}:limit:{l}:sort:{f} → paginated list
products:category:{categoryId}            → products by category
products:featured                         → featured products
product:views:{id}                        → view count
```
