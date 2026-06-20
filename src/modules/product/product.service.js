const Product = require("./product.model");
const { redis } = require("../../config/redis");

/**
 * ═══════════════════════════════════════════════════════════════════
 * PRODUCT SERVICE — Redis Caching Patterns in Practice
 * ═══════════════════════════════════════════════════════════════════
 *
 * This module demonstrates THREE caching patterns:
 *
 * 1. CACHE-ASIDE (getProductById, getProducts)
 *    → Check cache → miss → query DB → populate cache → return
 *    → Most common pattern, used for reads
 *
 * 2. WRITE-THROUGH (updateProduct)
 *    → Update DB → update cache → return
 *    → Used when you want fresh data in cache immediately after writes
 *
 * 3. CACHE INVALIDATION (updateProduct, deleteProduct)
 *    → On data change, delete related cache keys
 *    → The hardest part: knowing WHICH keys to invalidate
 */

// ─── REDIS KEY HELPERS ──────────────────────────────────────────────

const KEYS = {
  product: (id) => `product:${id}`,
  productList: (query) => {
    const { page = 1, limit = 10, sort = "createdAt", category } = query;
    // Every unique query combo gets its own cache key
    // This prevents cache collisions (different queries returning same cached data)
    let key = `products:list:page:${page}:limit:${limit}:sort:${sort}`;
    if (category) key += `:cat:${category}`;
    return key;
  },
  featuredProducts: () => "products:featured",
  productViews: (id) => `product:views:${id}`,
  categoryProducts: (category) => `products:category:${category}`,
};

// ─── TTL CONSTANTS ──────────────────────────────────────────────────

const TTL = {
  PRODUCT_DETAIL: 600, // 10 min — individual product cache
  PRODUCT_LIST: 300, // 5 min — list caches are shorter because they change more often
  FEATURED: 600, // 10 min — featured products don't change often
  NULL_RESULT: 60, // 1 min — cache "not found" to prevent DB hammering
};

// ═══════════════════════════════════════════════════════════════════
// GET PRODUCT BY ID — Cache-Aside Pattern
// ═══════════════════════════════════════════════════════════════════

/**
 * CACHE-ASIDE PATTERN — Step by step:
 *
 * 1. redis.get(`product:${id}`) → Check if product is in cache
 *
 * 2. If cache HIT (data exists):
 *    - JSON.parse the cached string → return it
 *    - Total time: ~0.3ms (network to Redis + parse)
 *    - MongoDB is never touched
 *
 * 3. If cache MISS (data is null):
 *    - Query MongoDB: Product.findById(id) → ~5-10ms
 *    - Store result in Redis: redis.set(key, JSON.stringify(product), 'EX', 600)
 *    - Next request for this product will be a HIT
 *
 * WHY JSON.stringify / JSON.parse?
 * Redis stores strings. JavaScript objects must be serialized.
 * JSON is the simplest, most compatible format.
 *
 * ALTERNATIVE: Use Redis Hashes (HSET product:123 name "iPhone" price 999)
 * Pro: Can read/write individual fields without full serialize/deserialize
 * Con: More complex code, can't easily cache nested objects
 * Verdict: For read-heavy caching, JSON strings are simpler and faster
 *
 * ALTERNATIVE: Use msgpack or protobuf instead of JSON
 * Pro: Smaller size, faster serialize/deserialize
 * Con: Not human-readable in redis-cli, more dependencies
 * Verdict: JSON is fine for 99% of use cases. Optimize later if needed.
 */

const getProductById = async (id) => {
  const cacheKey = KEYS.product(id);

  // Step 1: Check cache
  const cached = await redis.get(cacheKey);

  if (cached) {
    // Cache HIT — return immediately
    // We add a _cache meta field so the API consumer (and you during testing)
    // can see if the response came from cache or DB
    const product = JSON.parse(cached);
    return { ...product, _cache: "HIT" };
  }

  // Step 2: Cache MISS — query MongoDB
  const product = await Product.findById(id).lean();
  // .lean() returns a plain JS object instead of a Mongoose document
  // Why? ~3x faster and uses less memory. We don't need Mongoose methods (save, validate)
  // since we're just reading data.

  if (!product) {
    // Cache null results with short TTL to prevent "cache stampede" on non-existent products
    // Without this: 1000 requests for deleted product #999 = 1000 DB queries
    // With this: 1 DB query, then cache "null" for 60 seconds
    await redis.set(cacheKey, JSON.stringify(null), "EX", TTL.NULL_RESULT);
    return null;
  }

  // Step 3: Store in cache
  await redis.set(cacheKey, JSON.stringify(product), "EX", TTL.PRODUCT_DETAIL);

  // Also increment view counter (we'll use this in the Leaderboard module)
  await redis.incr(KEYS.productViews(id));

  return { ...product, _cache: "MISS" };
};

// ═══════════════════════════════════════════════════════════════════
// GET PRODUCTS LIST — Cache-Aside with Complex Keys
// ═══════════════════════════════════════════════════════════════════

/**
 * LIST CACHING — The key naming challenge
 *
 * Each unique query needs its own cache key:
 *   /api/products?page=1&sort=price     → products:list:page:1:limit:10:sort:price
 *   /api/products?page=2&sort=price     → products:list:page:2:limit:10:sort:price
 *   /api/products?page=1&category=books → products:list:page:1:limit:10:sort:createdAt:cat:books
 *
 * This means N different list queries = N cache keys.
 * When a product is created/updated/deleted, ALL list caches might be stale.
 *
 * INVALIDATION STRATEGY FOR LISTS:
 * We use SCAN with pattern matching to find and delete all list cache keys.
 * SCAN is O(n) but non-blocking (iterates incrementally), unlike KEYS which blocks Redis.
 *
 * ALTERNATIVE: Maintain a Set of list cache keys
 *   SADD cache:product_lists "products:list:page:1:..." "products:list:page:2:..."
 *   On invalidation: SMEMBERS → DEL all → DEL the set
 *   Pro: Faster invalidation (no SCAN needed)
 *   Con: More complex, another thing to maintain
 */

const getProducts = async (query = {}) => {
  const {
    page = 1,
    limit = 10,
    sort = "createdAt",
    category,
    search,
  } = query;

  // Don't cache search queries (too many variations, rarely repeated exactly)
  if (search) {
    return getProductsFromDB(query);
  }

  const cacheKey = KEYS.productList(query);

  // Check cache
  const cached = await redis.get(cacheKey);
  if (cached) {
    return { ...JSON.parse(cached), _cache: "HIT" };
  }

  // Cache miss — query DB
  const result = await getProductsFromDB(query);

  // Store in cache
  await redis.set(cacheKey, JSON.stringify(result), "EX", TTL.PRODUCT_LIST);

  return { ...result, _cache: "MISS" };
};

const getProductsFromDB = async (query) => {
  const { page = 1, limit = 10, sort = "createdAt", category, search } = query;
  const skip = (page - 1) * limit;

  const filter = {};
  if (category) filter.category = category;
  if (search) filter.$text = { $search: search };

  const sortMap = {
    price: { price: 1 },
    "-price": { price: -1 },
    name: { name: 1 },
    newest: { createdAt: -1 },
    createdAt: { createdAt: -1 },
  };

  const [products, total] = await Promise.all([
    Product.find(filter)
      .sort(sortMap[sort] || { createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  return {
    products,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / limit),
    },
  };
};

// ═══════════════════════════════════════════════════════════════════
// CREATE PRODUCT — Cache Invalidation
// ═══════════════════════════════════════════════════════════════════

/**
 * CREATE — No cache write (cache-aside is lazy)
 *
 * We only invalidate list caches because:
 * 1. The new product doesn't have a cache entry yet (it's new)
 * 2. But existing list caches now have stale totals/order
 *
 * We DON'T pre-populate the product cache because maybe nobody
 * will read this product immediately. Cache-aside = lazy.
 */

const createProduct = async (data) => {
  const product = await Product.create(data);

  // Invalidate all list caches (new product changes pagination/sorting)
  await invalidateListCaches();

  return product;
};

// ═══════════════════════════════════════════════════════════════════
// UPDATE PRODUCT — Write-Through + Cache Invalidation
// ═══════════════════════════════════════════════════════════════════

/**
 * UPDATE — Write-Through pattern
 *
 * We do TWO things after updating the DB:
 *
 * 1. UPDATE the individual product cache (write-through)
 *    Why? After an admin updates a product's price, the next customer
 *    who views it should see the new price, not a 10-min-old cached price.
 *
 * 2. INVALIDATE list caches
 *    Why? A name/price/category change affects sorting and filtering.
 *    If the product name changed from "iPhone 14" to "iPhone 15",
 *    the sorted list cache now has the wrong order.
 *
 * ALTERNATIVE: Just delete the product cache (cache-aside invalidation)
 * and let the next read repopulate it. This is simpler but means the
 * first read after an update is slow (cache miss + DB query).
 *
 * Write-through is a deliberate choice when you expect immediate reads
 * after writes (admin updates product → customer views it right away).
 */

const updateProduct = async (id, updates) => {
  const product = await Product.findByIdAndUpdate(id, updates, {
    new: true, // Return the updated document, not the old one
    runValidators: true, // Run Mongoose schema validators on update
  }).lean();

  if (!product) return null;

  // Write-through: update the individual product cache
  await redis.set(
    KEYS.product(id),
    JSON.stringify(product),
    "EX",
    TTL.PRODUCT_DETAIL
  );

  // Invalidate list caches (sorting/filtering might have changed)
  await invalidateListCaches();

  return product;
};

// ═══════════════════════════════════════════════════════════════════
// DELETE PRODUCT — Full Cache Invalidation
// ═══════════════════════════════════════════════════════════════════

const deleteProduct = async (id) => {
  const product = await Product.findByIdAndDelete(id);
  if (!product) return null;

  // Delete product cache
  await redis.del(KEYS.product(id));

  // Delete view counter
  await redis.del(KEYS.productViews(id));

  // Invalidate list caches
  await invalidateListCaches();

  return product;
};

// ═══════════════════════════════════════════════════════════════════
// GET FEATURED PRODUCTS — Simple cache with dedicated key
// ═══════════════════════════════════════════════════════════════════

const getFeaturedProducts = async () => {
  const cacheKey = KEYS.featuredProducts();

  const cached = await redis.get(cacheKey);
  if (cached) {
    return { products: JSON.parse(cached), _cache: "HIT" };
  }

  const products = await Product.find({ featured: true }).lean();
  await redis.set(cacheKey, JSON.stringify(products), "EX", TTL.FEATURED);

  return { products, _cache: "MISS" };
};

// ═══════════════════════════════════════════════════════════════════
// CACHE INVALIDATION HELPER
// ═══════════════════════════════════════════════════════════════════

/**
 * INVALIDATE LIST CACHES — Using SCAN (not KEYS!)
 *
 * WHY SCAN instead of KEYS?
 *
 * KEYS products:list:* → Returns ALL matching keys in one shot
 *   Problem: Redis is single-threaded. KEYS blocks ALL other operations.
 *   With 100,000 cache keys, KEYS can block Redis for 50-100ms.
 *   During that time: NO other client can read, write, or anything.
 *   In production, this can cause timeouts for ALL users.
 *
 * SCAN 0 MATCH products:list:* COUNT 100 → Returns ~100 keys at a time
 *   Redis processes other commands BETWEEN scan iterations.
 *   Never blocks. Clients keep working normally.
 *   Tradeoff: Takes more total time (multiple round trips) but doesn't block.
 *
 * RULE: NEVER use KEYS in production. Always use SCAN.
 * (KEYS is OK in redis-cli for debugging, just not in application code)
 *
 * ioredis provides scanStream() which handles the cursor iteration for us.
 */

const invalidateListCaches = async () => {
  const patterns = ["products:list:*", "products:featured", "products:category:*"];

  for (const pattern of patterns) {
    // scanStream handles cursor management automatically
    const stream = redis.scanStream({
      match: pattern,
      count: 100, // Hint to Redis: return ~100 keys per iteration
    });

    const keysToDelete = [];

    for await (const keys of stream) {
      keysToDelete.push(...keys);
    }

    if (keysToDelete.length > 0) {
      // DEL with multiple keys — one command for all matching keys
      await redis.del(...keysToDelete);
    }
  }
};

// ═══════════════════════════════════════════════════════════════════
// GET VIEW COUNT — Simple atomic counter
// ═══════════════════════════════════════════════════════════════════

/**
 * VIEW COUNTER — Redis INCR pattern
 *
 * INCR product:views:{id} is called every time someone reads a product.
 * This is a perfect Redis use case because:
 * 1. INCR is O(1) and atomic — handles millions of concurrent increments
 * 2. Counters don't need persistence — if you lose view counts, it's not catastrophic
 * 3. You can periodically sync to MongoDB if you need permanent records
 *
 * WHY not update MongoDB on every view?
 * MongoDB write for every view = enormous write load.
 * 10,000 views/min = 10,000 MongoDB writes/min = unnecessary.
 * Better: Redis INCR on every view, sync to MongoDB every 5 minutes.
 */

const getViewCount = async (id) => {
  const views = await redis.get(KEYS.productViews(id));
  return parseInt(views) || 0;
};

module.exports = {
  getProductById,
  getProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  getFeaturedProducts,
  getViewCount,
  invalidateListCaches,
  KEYS,
};
