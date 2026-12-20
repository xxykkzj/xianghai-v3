import { expect, type Page } from '@playwright/test';

export function accountMenu(page: Page) {
    return page.getByRole('button', { name: /^账号菜单/ });
}

export async function expectSignedIn(page: Page) {
    await expect(accountMenu(page)).toBeVisible();
}

export async function logout(page: Page) {
    await accountMenu(page).click();
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
}
