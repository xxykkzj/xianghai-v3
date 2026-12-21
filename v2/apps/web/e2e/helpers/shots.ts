import { test, type Page, type PlaywrightTestArgs, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';

type Flow = (args: PlaywrightTestArgs & PlaywrightWorkerArgs, info: TestInfo) => Promise<void>;

// 同一流程保留日常断言，只有截图项目重跑时写图片。
export function testWithShots(title: string, flow: Flow) {
  test(title, flow);
  test(title + ' · PR 截图', { tag: '@shots' }, flow);
}

export function takingShots() {
  return test.info().project.name === 'shots';
}

export async function shot(page: Page, filename: string, fullPage = false) {
  if (!takingShots()) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: test.info().outputPath('shots', filename), animations: 'disabled', fullPage });
}
