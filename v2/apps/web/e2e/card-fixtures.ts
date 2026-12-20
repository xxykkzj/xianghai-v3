import type { TestInfo } from '@playwright/test';

/** Disjoint six-digit synthetic card numbers for each browser and scenario. */
export function syntheticPrintedCardNumber(info: TestInfo, scenario: number): string {
  if (!Number.isInteger(scenario) || scenario < 1 || scenario > 99_999) throw new Error('Invalid synthetic card scenario');
  return String((info.project.name === 'msedge' ? 200_000 : 100_000) + scenario);
}

export function syntheticCardIdentityFixture(browser: string) {
  const browserDigit = browser === 'msedge' ? '2' : '1';
  return {
    deviceId: `00000000-0088-4000-8000-000000000${browserDigit}01`,
    legacyId: `00000000-0088-4000-8000-000000000${browserDigit}02`,
    chipSerial: `00aBc-synthetic-${browserDigit}-031`,
    legacySerial: `NO.99000${browserDigit}`,
  };
}
