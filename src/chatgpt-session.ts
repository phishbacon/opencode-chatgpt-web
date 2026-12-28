import { CHATGPT_COMPOSER_SELECTOR, chatGptThinkButtons } from "./chatgpt-ui/composer";
import {
  CHATGPT_EFFORT_CONTROL_SELECTOR,
  CHATGPT_EFFORT_ITEM_SELECTOR,
  activateChatGptEffortMenu,
  chatGptLockedEffortPanel,
  chatGptLockedEffortMessage,
  waitForChatGptEffortRange,
  readChatGptEffortSnapshot,
  type ChatGptEffortActivation,
} from "./chatgpt-ui/model-picker";
import { selectChatGptModelFamily } from "./adapters/chatgpt-web/model-selection";
import type { Locator, Page } from "playwright-core";
import type { ChatGptWebAccountCapabilities, ChatGptWebModelFamily } from "./chatgpt-web-models";

export const CHATGPT_NEW_CHAT_URL = "https://chatgpt.com/";
export function chatGptNewChatUrl(useTemporaryChats = false): string {
  return useTemporaryChats ? `${CHATGPT_NEW_CHAT_URL}?temporary-chat=true` : CHATGPT_NEW_CHAT_URL;
}

async function anyVisible(locator: Locator): Promise<boolean> {
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    if (await locator.nth(index).isVisible().catch(() => false)) return true;
  }
  return false;
}

export async function assertAuthenticatedChatGptPage(page: Page): Promise<void> {
  const composer = page.locator(
    CHATGPT_COMPOSER_SELECTOR,
  );
  if (!await anyVisible(composer)) {
    throw new Error("ChatGPT authentication could not be verified: no visible composer is present");
  }
}

export async function assertNewChatPage(page: Page, useTemporaryChats = false): Promise<void> {
  const url = new URL(page.url());
  const expected = new URL(CHATGPT_NEW_CHAT_URL);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname
    || (url.searchParams.get("temporary-chat") === "true") !== useTemporaryChats) {
    throw new Error(`ChatGPT left the requested new chat surface (${page.url()})`);
  }
}

type ChatGptCapabilityProbeOptions = {
  selectorTimeoutMs?: number;
  stableAbsenceMs?: number;
  settleMs?: number;
  signal?: AbortSignal;
  onFailureBeforeCleanup?: (error: unknown) => Promise<void>;
  /**
   * Read the range of this Sol row family before trusting it. The picker can open on a
   * bundled row ("Latest": 6.2 Sol + 6 Pro) whose slider spans Extra High and Pro stops
   * that the requested family's own row does not expose; trusting that range reported
   * account capabilities the composer then refused at Send (2026-12-28). Probes that must
   * not touch the picker's selection leave this unset and read the current surface.
   */
  selectFamily?: ChatGptWebModelFamily;
};

/** Undefined means the known Luna/Think control was verified, not merely a missing picker. */
export async function waitForChatGptEffortControl(
  page: Page,
  options: ChatGptCapabilityProbeOptions = {},
): Promise<Locator | undefined> {
  const composers = page.locator(CHATGPT_COMPOSER_SELECTOR).filter({ visible: true });
  const composer = composers;
  const composerForm = composer.locator("xpath=ancestor::form[1]");
  const effortButton = composerForm.locator(CHATGPT_EFFORT_CONTROL_SELECTOR).filter({ visible: true });
  const deadline = Date.now() + (options.selectorTimeoutMs ?? 30_000);
  const stableAbsenceMs = options.stableAbsenceMs ?? 3_000;
  let absenceSince: number | undefined;
  let presenceObservations = 0;
  while (true) {
    options.signal?.throwIfAborted();
    const effortVisible = await effortButton.isVisible();
    options.signal?.throwIfAborted();
    if (effortVisible) {
      presenceObservations += 1;
      absenceSince = undefined;
      if (presenceObservations >= 2) return effortButton;
      await new Promise(resolveSleep => setTimeout(resolveSleep, 100));
      continue;
    }
    presenceObservations = 0;
    const composerReady = await composers.count().then(count => count === 1).catch(() => false);
    const formReady = await composerForm.count().then(count => count === 1).catch(() => false);
    const documentReady = await page.evaluate(() => document.readyState === "complete").catch(() => false);
    if (composerReady && formReady && documentReady) {
      absenceSince ??= Date.now();
    } else {
      absenceSince = undefined;
    }
    if (Date.now() >= deadline) {
      // ChatGPT can mount a usable composer before the account's model list arrives.
      // A short absence is not a capability result; use the complete inspection budget.
      if (absenceSince !== undefined && Date.now() - absenceSince >= stableAbsenceMs) {
        options.signal?.throwIfAborted();
        // #932: UI drift on paid accounts must not overwrite the catalog with Luna-only.
        const think = chatGptThinkButtons(composer);
        const pressed = await think.count() === 1
          ? await think.first().getAttribute("aria-pressed", { timeout: 5_000, signal: options.signal })
          : null;
        options.signal?.throwIfAborted();
        if (pressed !== "true" && pressed !== "false") {
          throw new Error("Could not identify ChatGPT's model controls. Reload ChatGPT in the launcher and retry setup.");
        }
        return undefined;
      }
      throw new Error("ChatGPT account capability probe did not reach a stable composer state");
    }
    await new Promise(resolveSleep => setTimeout(resolveSleep, 100));
  }
}

/**
 * A hydrated picker keeps rendering for a while after its first paint. Two identical
 * reads across this window reject the transient ranges hydration publishes — a full
 * Pro step array on an account whose settled slider stops at High — so a probe never
 * caches capabilities the composer later refuses.
 */
const CHATGPT_CAPABILITY_SNAPSHOT_SETTLE_MS = 250;

/** Read only the selected model's rendered range; callers own selection and menu cleanup. */
export async function readChatGptEffortCapabilities(
  activation: ChatGptEffortActivation,
  options: Pick<ChatGptCapabilityProbeOptions, "selectorTimeoutMs" | "signal"> = {},
): Promise<ChatGptWebAccountCapabilities & { extraHighAvailable: boolean }> {
  options.signal?.throwIfAborted();
  const timeout = options.selectorTimeoutMs ?? 70_000;
  // Model radio rows can hydrate before the effort control. They carry no evidence
  // of the account's reasoning range, so an absent slider must fail, not cache false.
  if (await waitForChatGptEffortRange(activation, timeout, options.signal) === "locked") {
    throw new Error(await chatGptLockedEffortMessage(chatGptLockedEffortPanel(activation.menu)));
  }
  const settleDeadline = Date.now() + timeout;
  let previous: Awaited<ReturnType<typeof readChatGptEffortSnapshot>> | undefined;
  for (;;) {
    const snapshot = await readChatGptEffortSnapshot(activation.sliderContainer);
    options.signal?.throwIfAborted();
    const settled = previous !== undefined
      && previous.min === snapshot.min && previous.max === snapshot.max && previous.value === snapshot.value
      && previous.available.length === snapshot.available.length
      && previous.available.every((available, index) => available === snapshot.available[index]);
    previous = snapshot;
    if (settled) {
      return { solAvailable: true, extraHighAvailable: snapshot.available[3] === true, proAvailable: snapshot.available[4] === true };
    }
    if (Date.now() >= settleDeadline) {
      throw new Error("ChatGPT effort availability did not settle on one rendered range");
    }
    await new Promise(resolveSleep => setTimeout(resolveSleep, CHATGPT_CAPABILITY_SNAPSHOT_SETTLE_MS));
  }
}

export async function detectChatGptAccountCapabilities(
  page: Page,
  options: ChatGptCapabilityProbeOptions = {},
): Promise<ChatGptWebAccountCapabilities & { extraHighAvailable: boolean }> {
  let effortButton: Locator | undefined;
  try {
    effortButton = await waitForChatGptEffortControl(page, options);
  } catch (error) {
    await options.onFailureBeforeCleanup?.(error);
    throw error;
  }
  if (!effortButton) return { solAvailable: false, extraHighAvailable: false, proAvailable: false };
  try {
    let activation = await activateChatGptEffortMenu(page, effortButton, { settleMs: options.settleMs });
    options.signal?.throwIfAborted();
    // Pin the requested row family when the caller owns the selection (the live
    // inspection mirrors the smoke test's family choice). Slider-only pickers have no
    // rows and are read as-is.
    if (options.selectFamily !== undefined
      && await activation.menu.locator(CHATGPT_EFFORT_ITEM_SELECTOR).count() > 0) {
      activation = await selectChatGptModelFamily(activation, options.selectFamily, () =>
        activateChatGptEffortMenu(page, effortButton!, { settleMs: options.settleMs }));
      options.signal?.throwIfAborted();
    }
    return await readChatGptEffortCapabilities(activation, options);
  } catch (error) {
    await options.onFailureBeforeCleanup?.(error);
    throw error;
  } finally {
    await page.keyboard.press("Escape").catch(() => {});
  }
}
