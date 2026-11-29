import type { Person, CategoryMeta } from "@/types";
import { shuffle } from "@/lib/game/selection";

// Import all category data
import movieStarsData from "./movie-stars.json";
import musiciansData from "./musicians.json";
import athletesData from "./athletes.json";
import realityTvData from "./reality-tv.json";
import politiciansData from "./politicians.json";
import comediansData from "./comedians.json";
import influencersData from "./influencers.json";
import techCeosData from "./tech-ceos.json";
import modelsData from "./models.json";
import chefsData from "./chefs.json";

/** Category data structure from JSON files */
export interface CategoryData {
  id: string;
  name: string;
  description: string;
  icon: string;
  type: string;
  people: Person[];
}

/** All category data */
export const CATEGORIES_DATA: CategoryData[] = [
  movieStarsData as CategoryData,
  musiciansData as CategoryData,
  athletesData as CategoryData,
  realityTvData as CategoryData,
  politiciansData as CategoryData,
  comediansData as CategoryData,
  influencersData as CategoryData,
  techCeosData as CategoryData,
  modelsData as CategoryData,
  chefsData as CategoryData,
];

/** Prototype-safe lookup index by category ID */
const CATEGORY_MAP = new Map<string, CategoryData>(
  CATEGORIES_DATA.map((category) => [category.id, category])
);

/** Get category metadata with people counts */
export function getCategoryMeta(): CategoryMeta[] {
  return CATEGORIES_DATA.map((cat) => ({
    id: cat.id,
    name: cat.name,
    icon: cat.icon as CategoryMeta["icon"],
    description: cat.description,
    peopleCount: cat.people.length,
  }));
}

/** Get all people from a category */
export function getPeopleByCategory(categoryId: string): Person[] {
  const category = CATEGORY_MAP.get(categoryId);
  return category?.people ?? [];
}

/** Get all people from all categories */
export function getAllPeople(): Person[] {
  return CATEGORIES_DATA.flatMap((c) => c.people);
}

/** Get a random unbiased Fisher-Yates selection of people across all categories */
export function getRandomPeople(count: number): Person[] {
  if (!Number.isFinite(count) || count <= 0) {
    return [];
  }
  const allPeople = getAllPeople();
  return shuffle(allPeople).slice(0, Math.floor(count));
}

/** Get category by ID */
export function getCategoryById(categoryId: string): CategoryData | undefined {
  return CATEGORY_MAP.get(categoryId);
}
