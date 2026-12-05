import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function start(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Try Gujarati Asset Survey" }).click();
}

async function run(page: Page) {
  await page.getByRole("button", { name: "Run QA", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Measurement results" })).toBeVisible();
}

test("scans the shipped fixture, verifies both fixes, exports, and resumes", async ({ page }) => {
  await start(page);
  await run(page);
  await expect(page.getByRole("row").filter({ hasText: /360px.*Clipped text/ })).toContainText("fail");
  await expect(page.getByRole("row").filter({ hasText: /1280px.*Clipped text/ })).toContainText("pass");
  await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeDisabled();

  for (const title of ["Wrap label", "Full-width mobile CTA"]) {
    await page.getByRole("radio", { name: new RegExp(title) }).check();
    const original = page.frameLocator('iframe[title="Original screen"]').locator(".survey-cta");
    const proposed = page.frameLocator('iframe[title="Proposed screen"]').locator(".survey-cta");
    await expect(original).not.toBeEmpty();
    await expect(proposed).toHaveText((await original.textContent())!);
    await page.getByRole("button", { name: "Apply to a copy" }).click();
    await page.getByRole("button", { name: "Retest fix" }).click();
    await expect(page.locator(".results").getByText("8 / 8 passed", { exact: true })).toBeVisible();
    if (title === "Wrap label") {
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeDisabled();
    }
  }

  for (const [format, fragment] of [["md", "Objective checks passed"], ["html", "survey-cta"], ["full", "Corrected screen"]]) {
    await page.getByLabel("Export format").selectOption(format);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
    expect(await readFile(await download.path(), "utf-8")).toContain(fragment);
    if (format === "full") {
      const exported = await page.context().newPage();
      await exported.context().setOffline(true);
      await exported.setContent(await readFile(await download.path(), "utf-8"));
      const button = exported.frameLocator("iframe").locator(".survey-cta");
      await expect(button).toBeVisible();
      expect(await button.evaluate(async element => {
        await element.ownerDocument.fonts.ready;
        return Array.from(element.ownerDocument.fonts).some(font =>
          font.family.includes("Noto Sans Gujarati") && font.status === "loaded");
      })).toBe(true);
      await exported.close();
      await page.context().setOffline(false);
    }
  }
  await page.getByRole("button", { name: "Present", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inspector" })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Resume Asset Survey" }).click();
  await expect(page.locator(".results").getByText("8 / 8 passed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit scope" }).click();
  await page.getByLabel("1280px", { exact: true }).uncheck();
  await run(page);
  await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeDisabled();
  await expect(page.getByText("Measurement history")).toBeVisible();
});

test("invalid scope, a clean run, and mobile preview scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await start(page);
  await page.getByLabel("Clipped text").uncheck();
  await page.getByLabel("Horizontal overflow").uncheck();
  await page.getByRole("button", { name: "Run QA", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Choose at least one viewport width and one layout rule.");
  await page.getByLabel("Horizontal overflow").check();
  await page.getByRole("button", { name: "Retry scan" }).click();
  await expect(page.getByText("No layout issues found.")).toBeVisible();
  await expect(page.getByText("4 / 4 passed", { exact: true })).toBeVisible();
  await page.getByLabel("Preview width").selectOption("1280");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("recovers from an invalid saved review", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("release-qa:1:gujarati-asset-survey", '{"version":0}'));
  await start(page);
  await run(page);
  await expect(page.getByText("The saved review could not be read. You can start a fresh sample.")).toBeVisible();
});


test("renders a finding without an automated fix and a separate unavailable result", async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const append = document.body.append.bind(document.body);
    document.body.append = (...nodes) => {
      for (const node of nodes) {
        if (node instanceof HTMLIFrameElement && node.getAttribute("aria-hidden") === "true") {
          node.srcdoc = '<!doctype html><div style="width:2000px">Wide test element</div>';
        }
      }
      append(...nodes);
    };
  });
  await run(page);
  await expect(page.getByRole("button", { name: /Horizontal overflow.*blocker/ })).toBeVisible();
  await expect(page.getByText("Needs manual investigation.", { exact: false })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await expect(page.locator(".results").getByText("unavailable", { exact: true })).toHaveCount(4);
  await expect(page.locator(".results").getByText("0 / 8 passed")).toBeVisible();
  await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeDisabled();
});

test("operates the scope by keyboard and retries a failed scan", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Release QA" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Try Gujarati Asset Survey" })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.evaluate(() => {
    const append = document.body.append.bind(document.body);
    document.body.append = () => {
      document.body.append = append;
      throw new Error("The preview could not be mounted.");
    };
  });
  const submit = dialog.getByRole("button", { name: "Run QA", exact: true });
  await submit.focus();
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("The preview could not be mounted.");
  await dialog.getByRole("button", { name: "Retry scan" }).press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Measurement results" })).toBeVisible();
});

test("saves, accepts, and checks a test invoice through the workspace", async ({ page }) => {
  const version = '"62865967-026b-4b81-9cc7-519f82393230"';
  const acceptedId = "928ca047-9c22-4877-839c-48c4ba53a533";
  let snapshot: { retests: { id: string; revisionId: string }[] } | undefined;
  let status = "pending";
  let invoiceCreated = false;
  await page.route("**/api/workspace", route => route.fulfill({ json: {
    auth: { url: new URL(route.request().url()).origin, key: "test-publishable" }, billing: true,
  } }));
  await page.route("**/auth/v1/otp", async route => {
    expect(route.request().postDataJSON()).toEqual({ email: "demo@example.com", create_user: false });
    await route.fulfill({ json: {} });
  });
  await page.route("**/auth/v1/verify", route => route.fulfill({ json: { access_token: "browser-test-token" } }));
  await page.route("**/api/reviews/gujarati-asset-survey", async route => {
    expect(route.request().headers().authorization).toBe("Bearer browser-test-token");
    expect(route.request().headers()["if-none-match"]).toBe("*");
    snapshot = route.request().postDataJSON();
    await route.fulfill({ status: 201, headers: { etag: version }, json: snapshot });
  });
  await page.route("**/api/reviews/gujarati-asset-survey/accept", async route => {
    expect(route.request().headers()["if-match"]).toBe(version);
    const retest = snapshot!.retests.at(-1)!;
    await route.fulfill({ json: { id: acceptedId, revisionId: retest.revisionId, retestId: retest.id } });
  });
  await page.route("**/api/acceptances/" + acceptedId + "/invoice", async route => {
    if (route.request().method() === "POST") {
      expect(route.request().postData()).toBeNull();
      invoiceCreated = true;
    }
    if (!invoiceCreated) return route.fulfill({ status: 404, json: { error: "Test invoice not found." } });
    await route.fulfill({ json: { status, amount: 300, currency: "usd", hostedUrl: "https://invoice.stripe.com/i/test" } });
  });

  await start(page);
  await run(page);
  await page.getByRole("radio", { name: /Wrap label/ }).check();
  await page.getByRole("button", { name: "Apply to a copy" }).click();
  await page.getByRole("button", { name: "Retest fix" }).click();
  await expect(page.locator(".results").getByText("8 / 8 passed")).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill("demo@example.com");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByLabel("Sign-in code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code" }).click();
  const accept = page.getByRole("button", { name: "Accept verified review" });
  await expect(accept).toBeDisabled();
  await page.getByRole("button", { name: "Save to shared workspace" }).click();
  await accept.click();
  await page.getByRole("button", { name: "Create test invoice" }).click();
  await expect(page.getByRole("link", { name: "Open Stripe test invoice" })).toHaveAttribute("href", "https://invoice.stripe.com/i/test");
  await expect(page.getByText("Payment status: pending")).toBeVisible();
  status = "paid";
  await page.getByRole("button", { name: "Refresh payment status" }).click();
  await expect(page.getByText("Payment status: paid")).toBeVisible();
  await page.getByRole("button", { name: "Present", exact: true }).click();
  await page.getByRole("button", { name: "Exit present mode" }).click();
  await expect(page.getByText("Payment status: paid")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Payment status: paid")).toHaveCount(0);
});

test("Undo restores the previous copy and requires a fresh retest while preserving both past results", async ({ page }) => {
  await start(page);
  await run(page);

  for (const title of ["Wrap label", "Full-width mobile CTA"]) {
    await page.getByRole("radio", { name: new RegExp(title) }).check();
    await page.getByRole("button", { name: "Apply to a copy" }).click();
    await page.getByRole("button", { name: "Retest fix" }).click();
    await expect(page.locator(".results").getByText("8 / 8 passed")).toBeVisible();
  }

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeDisabled();
  const proposed = page.frameLocator('iframe[title="Proposed screen"]').locator(".survey-cta");
  await expect(proposed).toBeVisible();
  await expect.poll(async () => proposed.evaluate(button => {
    const view = button.ownerDocument.defaultView!;
    return button.clientWidth < button.parentElement!.clientWidth && view.getComputedStyle(button).whiteSpace === "normal";
  })).toBe(true);
  await page.getByText("Measurement history", { exact: true }).click();
  await expect(page.getByText(/Retest 1 · 360/)).toBeVisible();
  await expect(page.getByText(/Retest 2 · 360/)).toBeVisible();
  await page.getByRole("button", { name: "Retest fix" }).click();
  await expect(page.locator(".results").getByText("8 / 8 passed", { exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Corrected HTML" })).toBeEnabled();
});

test("keeps earlier fixture measurements accessible and copies measured evidence into the ticket", async ({ page }) => {
  await page.addInitScript(() => {
    const scope = { stateId: "review", locale: "gu", widths: [360], rules: ["clipping"] };
    const run = {
      id: "older", label: "Original scan 1", scope, fixtureRevision: "survey-1", ruleVersion: "layout-1",
      results: [{ rule: "clipping", width: 360, status: "fail", measured: 240, allowed: 150, selector: ".survey-cta" }],
    };
    localStorage.setItem("release-qa:1:gujarati-asset-survey", JSON.stringify({
      version: 1, id: "gujarati-asset-survey", scope, runs: [run], retests: [], revisions: [],
    }));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Resume Asset Survey" }).click();
  await expect(page.getByRole("heading", { name: "Measurement results" })).toHaveCount(0);
  await page.getByText("Measurement history", { exact: true }).click();
  await page.getByText("Original scan 1 · 360px · survey-1 / layout-1", { exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "Clipped text" })).toContainText("240 / 150px");
  await page.getByRole("button", { name: "Set scope and run" }).click();
  await run(page);
  await page.getByRole("button", { name: "Copy ticket" }).click();
  const ticket = await page.locator("body").getAttribute("data-copied");
  expect(ticket).toMatch(/360px viewport · \d+px measured \/ \d+px allowed/);
  expect(ticket).toContain("Selector .survey-cta");
  expect(ticket).toContain("Reproduce:");
  expect(ticket).toContain("Retest:");
});

test("keeps separate language cases, resets approval after wording changes, and includes guidance in the handoff", async ({ page }) => {
  await start(page);
  await run(page);
  const review = page.getByRole("region", { name: "Language review" });
  async function add(locale: string, title: string, wording: string) {
    await review.getByRole("button", { name: "Add language case" }).click();
    await review.getByLabel("Language code").fill(locale);
    await review.getByLabel("Case title").fill(title);
    await review.getByLabel("Expected wording").fill(wording);
    await review.getByLabel("Review instructions").fill("Confirm wording against the approved text.");
    await review.getByRole("button", { name: "Save language case" }).click();
  }

  await add("gu", "Survey action", "સર્વે મોકલો");
  await add("hi-IN", "Confirmation message", "सर्वे भेजें");
  await review.getByLabel("Status for Survey action").selectOption("approved");
  await review.getByLabel("Status for Confirmation message").selectOption("changes");
  await page.reload();
  await page.getByRole("button", { name: "Resume Asset Survey" }).click();
  await expect(review.getByLabel("Status for Survey action")).toHaveValue("approved");
  await review.getByRole("button", { name: "Edit Survey action" }).click();
  await review.getByLabel("Expected wording").fill("સર્વેની વિગતો મોકલો");
  await review.getByRole("button", { name: "Save language case" }).click();
  await expect(review.getByLabel("Status for Survey action")).toHaveValue("pending");
  await expect(review.getByLabel("Status for Confirmation message")).toHaveValue("changes");

  const [exported] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download", exact: true }).click(),
  ]);
  const report = await readFile(await exported.path(), "utf8");
  expect(report).toContain("Survey action · gu");
  expect(report).toContain("સર્વેની વિગતો મોકલો");
  expect(report).toContain("Confirmation message · hi-IN");
  expect(report).toContain("Confirm wording against the approved text.");
});

test("creates a workspace and project before starting a survey", async ({ page }) => {
  const workspace = { id: "209d75d8-ab9f-4c7a-9213-12de65c0033e", name: "Localization" };
  const project = { id: "f5e71df5-b307-43d1-b0bf-3520bd853dff", name: "Release review" };
  await page.route("**/api/workspace", route => route.fulfill({ json: {
    auth: { url: new URL(route.request().url()).origin, key: "test-publishable" }, billing: false,
  } }));
  await page.route("**/auth/v1/otp", route => route.fulfill({ json: {} }));
  await page.route("**/auth/v1/verify", route => route.fulfill({ json: { access_token: "browser-test-token" } }));
  await page.route("**/api/workspaces", async route => {
    expect(route.request().headers().authorization).toBe("Bearer browser-test-token");
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    expect(route.request().postDataJSON()).toEqual({ name: workspace.name });
    return route.fulfill({ status: 201, json: workspace });
  });
  await page.route("**/api/workspaces/" + workspace.id + "/projects", async route => {
    expect(route.request().headers().authorization).toBe("Bearer browser-test-token");
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    expect(route.request().postDataJSON()).toEqual({ name: project.name });
    return route.fulfill({ status: 201, json: { ...project, workspace_id: workspace.id } });
  });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("demo@example.com");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByLabel("Sign-in code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code" }).click();
  await page.getByLabel("Workspace name", { exact: true }).fill(workspace.name);
  await page.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(workspace.id);
  await page.getByLabel("Project name", { exact: true }).fill(project.name);
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: project.name })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Measurement results" })).toHaveCount(0);
});
