/**
 * Image caching utilities using IndexedDB.
 * Enforces sanitized raster data URLs, bounded cache size, and transactional LRU eviction.
 */

import { db } from "@/lib/db";
import { sanitizeImageSrc } from "@/lib/core";
import { MAX_CACHED_IMAGES, IMAGE_CACHE_EXPIRY } from "@/lib/constants";

/**
 * Get a cached image by person ID.
 * Purges expired or unsafe entries automatically.
 */
export async function getCachedImage(personId: string): Promise<string | null> {
  try {
    const cached = await db.cachedImages
      .where("personId")
      .equals(personId)
      .first();

    if (!cached) return null;

    if (Date.now() - cached.createdAt > IMAGE_CACHE_EXPIRY) {
      await db.cachedImages.delete(cached.id);
      return null;
    }

    const safeSrc = sanitizeImageSrc(cached.imageBase64);
    if (!safeSrc) {
      await db.cachedImages.delete(cached.id);
      return null;
    }

    await db.cachedImages.update(cached.id, {
      lastAccessed: Date.now(),
    });

    return safeSrc;
  } catch (error) {
    console.error("Error getting cached image:", error);
    return null;
  }
}

/**
 * Cache a sanitized raster image for a person inside an atomic transaction
 * with bounded LRU eviction.
 */
export async function cacheImage(
  personId: string,
  imageBase64: string
): Promise<boolean> {
  const safeSrc = sanitizeImageSrc(imageBase64);
  if (!safeSrc) {
    return false;
  }

  try {
    await db.transaction("rw", db.cachedImages, async () => {
      const count = await db.cachedImages.count();
      if (count >= MAX_CACHED_IMAGES) {
        const evictCount = Math.max(1, Math.ceil(MAX_CACHED_IMAGES * 0.1));
        const toEvict = await db.cachedImages
          .orderBy("lastAccessed")
          .limit(evictCount)
          .toArray();
        const idsToDelete = toEvict.map((img) => img.id);
        await db.cachedImages.bulkDelete(idsToDelete);
      }

      const now = Date.now();
      await db.cachedImages.where("personId").equals(personId).delete();
      await db.cachedImages.put({
        id: `img-${personId}`,
        personId,
        imageBase64: safeSrc,
        createdAt: now,
        lastAccessed: now,
      });
    });
    return true;
  } catch (error) {
    console.error("Error caching image:", error);
    return false;
  }
}

/**
 * Clear all cached images
 */
export async function clearImageCache(): Promise<void> {
  await db.cachedImages.clear();
}

/**
 * Get cache statistics
 */
export async function getCacheStats(): Promise<{
  count: number;
  oldestAccess: number | null;
  newestAccess: number | null;
}> {
  const count = await db.cachedImages.count();

  if (count === 0) {
    return { count, oldestAccess: null, newestAccess: null };
  }

  const oldest = await db.cachedImages.orderBy("lastAccessed").first();
  const newest = await db.cachedImages.orderBy("lastAccessed").last();

  return {
    count,
    oldestAccess: oldest?.lastAccessed ?? null,
    newestAccess: newest?.lastAccessed ?? null,
  };
}
