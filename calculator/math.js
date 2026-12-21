/**
 * Pure ES module math engine matching the `calculator-math-api` contract (v1).
 * Separated cleanly from DOM UI logic for easy unit testing.
 */

function assertFiniteNumber(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
}

export function add(a, b) {
  assertFiniteNumber(a, "a");
  assertFiniteNumber(b, "b");
  return a + b;
}

export function subtract(a, b) {
  assertFiniteNumber(a, "a");
  assertFiniteNumber(b, "b");
  return a - b;
}

export function multiply(a, b) {
  assertFiniteNumber(a, "a");
  assertFiniteNumber(b, "b");
  return a * b;
}

export function divide(a, b) {
  assertFiniteNumber(a, "a");
  assertFiniteNumber(b, "b");
  if (b === 0) {
    throw new RangeError("Cannot divide by zero");
  }
  return a / b;
}
