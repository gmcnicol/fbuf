// facebook_blocker.ts — v3.2
// -------------------------------------------------------------
// Playwright script: log into Facebook and **block** any profile that
// appears in your feed with a visible "Follow" button (meaning you do
// not follow that profile/page).  The script will:
//   • log in with creds from .env
//   • **pause completely** so you can solve captchas / 2‑FA / checkpoints
//   • resume **only after you press <ENTER> while on the News Feed**
//   • for every visible Follow‑button, open the post menu and **Block**
//   • scroll + repeat until MAX_BLOCKS or 100 scrolls are reached
// -------------------------------------------------------------
// ⚠️  DISCLAIMER
// Automating Facebook almost certainly violates its Terms of Service.
// Use a throw‑away / test account and understand the risks before you run this.
// -------------------------------------------------------------
// Quick‑start
// ----------
// 1.  npm init -y
// 2.  .env → FACEBOOK_EMAIL=you@example.com / FACEBOOK_PASSWORD=yourPass
// 3.  npm i -D playwright ts-node typescript dotenv
// 4.  npx playwright install chromium
// 5.  tsconfig.json → { "compilerOptions": { "module":"CommonJS","target":"ES2020" } }
// 6.  MAX_BLOCKS=5 ts-node facebook_blocker.ts
// -------------------------------------------------------------

import * as dotenv from 'dotenv';
import { chromium, Browser, Page, Locator } from 'playwright';
import * as readline from 'readline';

dotenv.config();

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const FB_EMAIL    = process.env.FACEBOOK_EMAIL;
const FB_PASS     = process.env.FACEBOOK_PASSWORD || process.env.FACEBOOK_PASS || process.env.FACEBOOK_PW;
const BASE_URL    = 'https://www.facebook.com';
const MAX_BLOCKS  = Number(process.env.MAX_BLOCKS || 5);

if (!FB_EMAIL || !FB_PASS) throw new Error('FACEBOOK_EMAIL / FACEBOOK_PASSWORD not set in .env');

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function waitForEnter(): Promise<void> {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('\n🧩  Handle checkpoint/captcha, then press <ENTER> once you\'re on the News Feed … ', () => {
      rl.close();
      res();
    });
  });
}

async function scrollToLoadMore(page: Page) {
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.8));
  await page.waitForTimeout(1200);               // allow posts to lazy‑load
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
async function login(page: Page) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });

  // Fill credentials **once** and submit. We purposely *don\'t* wait for
  // navigation here because Facebook may bounce through several intermediate
  // routes (captcha, 2‑FA, review checkpoints) and resolving too early/late
  // can leave Playwright in an unpredictable state.
  await page.fill('input[name="email"]', FB_EMAIL);
  await page.fill('input[name="pass"]',  FB_PASS);
  await page.click('button[type="submit"]');

  console.log('🔐  Credentials submitted. Finish any captcha or 2‑FA steps manually.');
  console.log('🚦  When you successfully land on your News Feed, press <ENTER> here to continue.');
  await waitForEnter();

  // Safety‑net: ensure the feed is present before we proceed (no timeout).
  await page.waitForSelector('div[role="feed"], div[role="main"]', { timeout: 0 });
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
/** Given the <span> inside a Follow‑button, attempt to extract the author/page name. */
async function getAuthorName(span: Locator): Promise<string> {
  try {
    const authorLink = span.locator('xpath=ancestor::*//a[@role="link" and @tabindex="0"]').first();
    const text = (await authorLink.textContent())?.trim();
    if (text) return text;
  } catch {}
  return 'Unknown author';
}

// ---------------------------------------------------------------------------
// Main block‑loop
// ---------------------------------------------------------------------------
async function blockViaFollowButtons(page: Page) {
  let blocked = 0;
  let scrolls = 0;
  const MAX_SCROLLS = 100;

  while (blocked < MAX_BLOCKS && scrolls < MAX_SCROLLS) {
    console.log(`\n🔄  Scan ${scrolls + 1}: currently blocked ${blocked}/${MAX_BLOCKS}`);

    // All visible "Follow" <span>s that are direct children of button‑divs
    const followSpans = page.locator('div[role="button"] > span:visible', { hasText: 'Follow' });
    const count = await followSpans.count();
    console.log(`   • Found ${count} candidate Follow buttons`);

    for (let i = 0; i < count && blocked < MAX_BLOCKS; i++) {
      const span    = followSpans.nth(i);
      const author  = await getAuthorName(span);

      console.log(`     • Processing ${author} …`);

      // Climb up until we reach an element that contains the post‑menu button
      const postRoot = span.locator('xpath=ancestor::*[descendant::div[@aria-label="Actions for this post"]][1]');
      if (await postRoot.count() === 0) {
        console.log(`       ⏭  No post container for ${author}`);
        continue;
      }

      const menuBtn = postRoot.locator('div[aria-label="Actions for this post"]').first();
      if (await menuBtn.count() === 0) {
        console.log(`       ⏭  No menu button for ${author}`);
        continue;
      }

      // --------------------------------------------------------
      // Open the contextual menu *and* click the Block option
      // --------------------------------------------------------
      await menuBtn.click();

      try {
        // Wait for the menu item containing "Block" (text varies per author)
        const blockItem = page.getByRole('menuitem', { name: /\bBlock\b/i }).last();
        await blockItem.waitFor({ state: 'visible', timeout: 4000 });
        await blockItem.scrollIntoViewIfNeeded();
        await blockItem.click();

        // Some flows show a confirmation dialog, others block immediately.
        // We try to click Confirm if present, otherwise carry on.
        const confirmBtn = page.getByRole('button', { name: /Confirm|Block/i }).first();
        if (await confirmBtn.isVisible().catch(() => false)) {
          await confirmBtn.click().catch(() => {});
        }

        blocked++;
        console.log(`       🔒  Blocked ${author}  (#${blocked}/${MAX_BLOCKS})`);
      } catch (err) {
        console.log(`       ⚠️  Could not block ${author} — ${(err as Error).message}`);
        await page.keyboard.press('Escape').catch(() => {}); // close menu if still open
      }

      await page.waitForTimeout(600); // small delay so Facebook can update the DOM
    }

    await scrollToLoadMore(page);
    scrolls++;
  }
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------
(async () => {
  const browser: Browser = await chromium.launch({ headless: false, slowMo: 40 });
  const context          = await browser.newContext();
  const page             = await context.newPage();

  try {
    await login(page);
    console.log('✅  Logged in — starting block loop');
    await blockViaFollowButtons(page);
    console.log('\n🎉  Finished — reached MAX_BLOCKS or scroll limit');
  } catch (err) {
    console.error(err);
  } finally {
    await browser.close();
  }
})();
