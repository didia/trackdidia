import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import "../i18n";

// Remembered view choices must not leak between tests.
afterEach(() => globalThis.sessionStorage?.clear());
