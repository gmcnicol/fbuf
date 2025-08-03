// facebook_blocker.ts — v3.3.3
// -------------------------------------------------------------
// Playwright script: log into Facebook and **block** any profile that
// appears in your feed with a visible "Follow" button (meaning you do
// not follow that profile/page).  The script will:
//   • log in with creds from .env
//   • **pause completely** so you can solve captchas / 2‑FA / checkpoints
//   • resume **only after you press <ENTER> while on the News Feed**
//   • for every visible Follow‑button, open the post menu and **Block**
//   • scroll + repeat until MAX_BLOCKS or 10 *consecutive* scans without a
//     block are reached
// -------------------------------------------------------------
// v3.3.3 — Fixes
//   • **Selector bug**: improper CSS selector (`div[@aria-label…]`) caused
//     "Unsupported token @" errors. Replaced with proper XPath/CSS combos:
//       – `postRoot` uses an XPath ancestor lookup.
//       – `menuBtn` uses CSS `div[aria-label="Actions for this post"]`.
//   • Added `const MENU_SELECTOR` for easy tweaking.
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
const MAX_SCANS   = 100;            // stop after this many *unproductive* scans

const AFTER_BLOCK_DELAY  = 1500;   // ms pause after each successful block
const BLOCK_ITEM_TIMEOUT = 6000;   // ms to wait for “Block …” menu item

// Post‑menu selector used throughout the script
const MENU_SELECTOR = 'div[aria-label="Actions for this post"]';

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
  await page.waitForTimeout(1500);               // allow posts to lazy‑load
}

async function wiggleScroll(page: Page) {
  // A slight scroll helps FB re‑focus event handlers after DOM mutations
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.25));
  await page.waitForTimeout(400);
}

async function reloadFeed(page: Page) {
  console.log('       🔄  Reloading News Feed after timeout …');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('div[role="feed"], div[role="main"]', { timeout: 0 });
  await page.waitForTimeout(2000); // let FB hydrate the DOM
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
async function login(page: Page) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });

  // Fill credentials **once** and submit.
  await page.fill('input[name="email"]', FB_EMAIL!);
  await page.fill('input[name="pass"]',  FB_PASS!);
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
  let scansWithoutBlocks = 0;

  while (blocked < MAX_BLOCKS && scansWithoutBlocks < MAX_SCANS) {
    console.log(`\n🔄  Scan ${scansWithoutBlocks + 1}: currently blocked ${blocked}/${MAX_BLOCKS}`);

    // All visible "Follow" <span>s that are direct children of button‑divs
    const followSpans = page.locator('div[role="button"] > span:visible', { hasText: 'Follow' });
    const count = await followSpans.count();
    console.log(`   • Found ${count} candidate Follow buttons`);

    let blockedThisScan = false;

    for (let i = 0; i < count && blocked < MAX_BLOCKS; i++) {
      const span    = followSpans.nth(i);
      const author  = await getAuthorName(span);

      console.log(`     • Processing ${author} …`);

      // Climb up until we reach an element that contains the post‑menu button
      const postRoot = span.locator('xpath=ancestor::*[.//div[@aria-label="Actions for this post"]][1]');
      if (await postRoot.count() === 0) {
        console.log(`       ⏭  No post container for ${author}`);
        continue;
      }

      const menuBtn = postRoot.locator(MENU_SELECTOR).first();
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
        await blockItem.waitFor({ state: 'visible', timeout: BLOCK_ITEM_TIMEOUT });
        await blockItem.scrollIntoViewIfNeeded();
        await blockItem.click();

        // Some flows show a confirmation dialog, others block immediately.
        const confirmBtn = page.getByRole('button', { name: /Confirm|Block/i }).first();
        if (await confirmBtn.isVisible().catch(() => false)) {
          await confirmBtn.click().catch(() => {});
        }

        blocked++;
        blockedThisScan = true;
        console.log(`       🔒  Blocked ${author}  (#${blocked}/${MAX_BLOCKS})`);

        // Give FB time to update its DOM and avoid accidental double‑clicks
        await page.waitForTimeout(AFTER_BLOCK_DELAY);
        await wiggleScroll(page); // keep the feed "alive"
      } catch (err) {
        console.log(`       ⚠️  Could not block ${author} — ${(err as Error).message}`);
        await page.keyboard.press('Escape').catch(() => {}); // close menu if still open

        // If the error smells like a timeout, reload the feed and restart the scan loop
        if (/timeout/i.test((err as Error).message)) {
          await reloadFeed(page);
          break; // break the for‑loop → while‑loop will iterate again with fresh DOM
        }

        await wiggleScroll(page);
      }
    }

    // Update scan counter based on whether any blocks occurred
    if (blockedThisScan) {
      scansWithoutBlocks = 0;
    } else {
      scansWithoutBlocks++;
    }

    await scrollToLoadMore(page);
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
    console.log('\n🎉  Finished — reached MAX_BLOCKS or scan limit');
  } catch (err) {
    console.error(err);
  } finally {
    await browser.close();
  }
})();
