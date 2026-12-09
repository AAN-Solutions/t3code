import { describe, expect, it } from "vitest";

import {
  type RawPr,
  actionScript,
  classify,
  failureHint,
  handlerOf,
  imageCacheName,
  riskCategoriesFor,
} from "./prInboxData";

const pr = (overrides: Partial<RawPr> = {}): RawPr => ({
  repo: "AAN-Solutions/punto",
  number: 42,
  title: "feat: algo",
  url: "https://github.com/AAN-Solutions/punto/pull/42",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  isDraft: false,
  mergeable: "MERGEABLE",
  reviewDecision: null,
  ownerApproved: false,
  labels: [],
  ci: "SUCCESS",
  red: [],
  novedad: null,
  ...overrides,
});

const factory = { owner: "AngelDuran23", risky: { dinero: ["app/Services/Billing/**"] } };

describe("classify", () => {
  it("puts a conflicting PR in Conflicto before anything else", () => {
    expect(classify(pr({ mergeable: "CONFLICTING", ci: "FAILURE" }), factory, null)?.group).toBe(
      "conflicto",
    );
  });

  it("puts a factory-stopped PR in Límite, with its failing check", () => {
    const item = classify(
      pr({ labels: ["agent:blocked"], ci: "FAILURE", red: [{ name: "test", url: null }] }),
      factory,
      null,
    );
    expect(item?.group).toBe("limite");
    expect(item?.failure).toBe("test");
  });

  it("marks a red PR nobody works on, and one the factory claimed", () => {
    expect(classify(pr({ ci: "FAILURE" }), factory, null)?.handler).toBe("nadie");
    expect(
      classify(pr({ ci: "FAILURE", labels: ["agent:in-progress"] }), factory, null)?.handler,
    ).toBe("trabajando");
  });

  it("drops PRs the merge station holds or deploys", () => {
    expect(classify(pr({ labels: ["en-cola"] }), factory, null)).toBeNull();
    expect(classify(pr({ labels: ["desplegando"] }), factory, null)).toBeNull();
  });

  it("asks for an Approve only until the owner gave one", () => {
    expect(classify(pr({ labels: ["needs-human-review"] }), factory, null)?.group).toBe("aprobar");
    expect(
      classify(pr({ labels: ["needs-human-review"], ownerApproved: true }), factory, null),
    ).toBeNull();
  });

  it("offers Fusionar only outside the factory", () => {
    expect(classify(pr(), null, null)?.group).toBe("fusionar");
    expect(classify(pr(), factory, null)).toBeNull();
  });

  it("explains with the Novedad's Título and Línea", () => {
    const item = classify(
      pr({
        ci: "FAILURE",
        novedad: "- **Título:** Cobro nuevo\n- **Línea:** Ahora puedes cobrar.",
      }),
      factory,
      null,
    );
    expect(item?.headline).toBe("Cobro nuevo");
    expect(item?.line).toBe("Ahora puedes cobrar.");
  });
});

describe("handlerOf", () => {
  it("reads the factory's claim and trigger labels", () => {
    expect(handlerOf(["agent:in-progress"])).toBe("trabajando");
    expect(handlerOf(["agent:implement"])).toBe("en-cola-fabrica");
    expect(handlerOf(["agent:review"])).toBe("en-cola-fabrica");
    expect(handlerOf(["fix"])).toBe("nadie");
  });
});

describe("riskCategoriesFor", () => {
  it("matches the factory globs and the always-risky paths", () => {
    expect(
      riskCategoriesFor(factory, [
        "app/Services/Billing/Invoice.php",
        ".github/workflows/ci.yml",
      ]).toSorted(),
    ).toEqual([".github", "dinero"]);
    expect(riskCategoriesFor(factory, ["database/migrations/2026_add.php"])).toEqual([
      "migraciones",
    ]);
  });
});

describe("actionScript", () => {
  const target = { repo: "AAN-Solutions/punto", number: 42 };

  it("approves as the PC's gh user", () => {
    expect(actionScript("aprobar", target)).toBe(
      "gh pr review 42 -R 'AAN-Solutions/punto' --approve",
    );
  });

  it("merges only through pr-merge-green on aan-vps", () => {
    expect(actionScript("fusionar", target)).toContain("vps-agent");
    expect(actionScript("fusionar", target)).toContain(
      "pr-merge-green --enqueue 42 AAN-Solutions/punto",
    );
  });

  it("retries by taking agent:review off, then on", () => {
    const script = actionScript("reintentar", target);
    expect(script.indexOf("--remove-label agent:review")).toBeLessThan(
      script.indexOf("--add-label agent:review"),
    );
  });

  it("refuses to close without a reason", () => {
    expect(() => actionScript("cerrar", target, "  ")).toThrow();
    expect(actionScript("cerrar", target, "ya está en main")).toContain("--comment");
  });
});

describe("helpers", () => {
  it("names a screenshot's cache file the same way every time", () => {
    const url = "https://github.com/AAN-Solutions/punto/blob/abc1234/docs/a.png";
    expect(imageCacheName(url)).toBe(imageCacheName(url));
    expect(imageCacheName(url)).toMatch(/^img-[0-9a-f]{8}\.b64$/);
  });

  it("gives a way out per kind of failing check", () => {
    expect(failureHint("pest")).toContain("test");
    expect(failureHint("oxlint")).toContain("lint");
  });
});
