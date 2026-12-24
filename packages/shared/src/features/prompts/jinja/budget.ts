import { fail } from "./errors";
import { isDict } from "./values";

const MAX_STEPS = 200_000;
const MAX_VALUE_LENGTH = 2_000_000;
const CHARACTERS_PER_STEP = 64;
// An item takes far more memory than a character of text.
const ITEMS_PER_STEP = 8;
// V8 searches in linear time only while its skip table covers the whole search
// text, which is limited to 250 characters.
const MAX_FAST_SEARCH_LENGTH = 250;
const SEARCH_COMPARISONS_PER_STEP = 16_384;

/**
 * Bounds CPU and memory of a render. Templates are user input and rendering is
 * synchronous, so work has to be paid for before it is done.
 */
export class JinjaBudget {
  private steps = 0;
  private outputLength = 0;
  private readonly sizes = new WeakMap<object, number>();

  charge(steps = 1): void {
    this.steps += steps;
    // Also stops on NaN and on negative costs, which would refund earlier work.
    if (!(steps >= 0 && this.steps <= MAX_STEPS))
      fail("Template exceeded the evaluation limit");
  }

  /** Steps for reading a value once. */
  readCost(value: unknown): number {
    return this.size(value) / CHARACTERS_PER_STEP;
  }

  chargeRead(value: unknown): void {
    if (typeof value === "string") this.checkSize(value);
    this.charge(Math.ceil(this.readCost(value)));
  }

  /** Pays for the memory of a new list. */
  chargeItems(items: unknown[]): void {
    this.charge(Math.ceil(items.length / ITEMS_PER_STEP));
  }

  /** Pays for a native substring search, which is quadratic at worst. */
  chargeSearch(text: string, search: string): void {
    if (search.length <= MAX_FAST_SEARCH_LENGTH) return;
    const positions = Math.max(0, text.length - search.length + 1);
    this.charge(
      Math.ceil((positions * search.length) / SEARCH_COMPARISONS_PER_STEP),
    );
  }

  /** Rejects an oversized result before it is allocated. */
  reserve(length: number): void {
    if (length > MAX_VALUE_LENGTH) fail("Template value is too large");
    this.charge(length / CHARACTERS_PER_STEP);
  }

  checkSize<T>(value: T): T {
    if (this.size(value) > MAX_VALUE_LENGTH)
      fail("Template value is too large");
    return value;
  }

  emit(text: string): string {
    this.reserve(text.length);
    this.outputLength += text.length;
    if (this.outputLength > MAX_VALUE_LENGTH)
      fail("Template output is too large");
    return text;
  }

  /**
   * Approximate printed length. Cached per object, so a list that repeats the
   * same child is cheap to measure while every occurrence still counts.
   */
  size(value: unknown): number {
    if (typeof value === "string") return value.length + 2;
    if (typeof value === "number") return numberSize(value);
    if (typeof value !== "object" || value === null) return 8;
    const cached = this.sizes.get(value);
    if (cached !== undefined) return cached;

    let size = 2;
    if (Array.isArray(value))
      for (const item of value) size += 2 + this.size(item);
    else if (isDict(value))
      for (const key of Object.keys(value))
        size += key.length + 6 + this.size(value[key]);
    this.sizes.set(value, size);
    return size;
  }
}

/** Large numbers print all of their up to 309 digits. */
function numberSize(value: number): number {
  const digits = Math.ceil(Math.log10(Math.abs(value) + 1));
  return Math.min(310, Math.max(8, digits));
}
