import { db } from "./schema";
import { createSingleFlightInitializer } from "./single-flight";
import { CATEGORIES_DATA } from "@/data/categories";
import { createNullProtoRecord } from "@/lib/core";
import type { DbInitState } from "@/lib/state";
import type { Person } from "@/types";

/**
 * Pure helper computing deterministic seeded people records from static category JSON.
 */
export function buildSeedPeople(): Person[] {
  return CATEGORIES_DATA.flatMap((category) =>
    category.people.map((person) => ({
      ...person,
      categoryId: category.id,
    }))
  );
}

/**
 * Pure prototype-safe category counter helper.
 */
export function countPeopleByCategory(
  people: readonly Pick<Person, "categoryId">[]
): Record<string, number> {
  const categoryCounts = createNullProtoRecord<number>();
  for (const person of people) {
    const current = Object.hasOwn(categoryCounts, person.categoryId)
      ? categoryCounts[person.categoryId]
      : 0;
    categoryCounts[person.categoryId] = current + 1;
  }
  return categoryCounts;
}

const seedInitializer = createSingleFlightInitializer(async () => {
  const allPeople = buildSeedPeople();
  await db.transaction("rw", db.people, async () => {
    const existingCount = await db.people.count();
    if (existingCount > 0) {
      return;
    }
    // bulkPut inside a read-write transaction guarantees idempotency with zero ConstraintError races
    await db.people.bulkPut(allPeople);
  });
});

/**
 * Seed the database with pre-built category data (single-flight & transactional).
 */
export async function seedCategories(): Promise<void> {
  return seedInitializer.run();
}

export function getSeedInitState(): DbInitState {
  return seedInitializer.getState();
}

export function resetSeedInitializer(): void {
  seedInitializer.reset();
}

/**
 * Check if database has been seeded
 */
export async function isDatabaseSeeded(): Promise<boolean> {
  const count = await db.people.count();
  return count > 0;
}

/**
 * Get statistics about seeded data
 */
export async function getSeededStats(): Promise<{
  totalPeople: number;
  categoryCounts: Record<string, number>;
}> {
  const people = await db.people.toArray();
  return {
    totalPeople: people.length,
    categoryCounts: countPeopleByCategory(people),
  };
}

/**
 * Atomically reseed the database (clear and bulkPut inside a single transaction).
 */
export async function reseedCategories(): Promise<void> {
  seedInitializer.reset();
  const allPeople = buildSeedPeople();
  await db.transaction("rw", db.people, async () => {
    await db.people.clear();
    await db.people.bulkPut(allPeople);
  });
  seedInitializer.reset();
}
