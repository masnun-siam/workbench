import { describe, expect, it } from "vitest";
import { formatLongDate } from "./format";
import { fillDate, placeholdersIn, slackToPlain } from "./slackText";
import type { SlackSearchResult } from "../types";

const people: SlackSearchResult[] = [{ id: "U123", label: "Ada Lovelace", kind: "person" }];

describe("placeholdersIn", () => {
  it("lists each name once in first-seen order", () => {
    expect(placeholdersIn("{{b}} and {{ a }} and {{b}}")).toEqual(["b", "a"]);
  });
  it("excludes {{date}}", () => {
    expect(placeholdersIn("Standup {{date}} {{yesterday}}")).toEqual(["yesterday"]);
  });
  it("returns nothing for plain text", () => {
    expect(placeholdersIn("no placeholders { here }")).toEqual([]);
  });
});

describe("fillDate", () => {
  it("fills {{date}} with formatLongDate(today)", () => {
    expect(fillDate("On {{date}}: {{x}}")).toBe(`On ${formatLongDate(new Date())}: {{x}}`);
  });
  it("fills every occurrence", () => {
    expect(fillDate("{{date}} {{ date }}")).not.toContain("{{");
  });
});

describe("slackToPlain", () => {
  it("resolves a mention through the directory, else keeps the id", () => {
    expect(slackToPlain("hi <@U123>", people)).toBe("hi @Ada Lovelace");
    expect(slackToPlain("hi <@U999>", people)).toBe("hi @U999");
    expect(slackToPlain("hi <@U999|bob>")).toBe("hi @bob");
  });
  it("turns broadcasts, channels and links into text", () => {
    expect(slackToPlain("<!here> see <#C1|dev> <https://x.io|the site> <https://y.io>")).toBe(
      "@here see #dev the site https://y.io",
    );
  });
  it("replaces known emoji and keeps unknown shortcodes", () => {
    expect(slackToPlain(":white_check_mark: done :not_a_real_one:")).toBe("✅ done :not_a_real_one:");
  });
  it("strips bold, italic, strike and code marks", () => {
    expect(slackToPlain("*bold* _it_ ~gone~ `code`")).toBe("bold it gone code");
    expect(slackToPlain("snake_case_name and 2*3*4")).toBe("snake_case_name and 2*3*4");
  });
});

describe("user groups", () => {
  const groups: SlackSearchResult[] = [{ id: "S123", label: "@backend", kind: "group", extra: "Backend team" }];

  it("renders <!subteam^ID> from the directory, falling back to the inline label, then @group", () => {
    expect(slackToPlain("ping <!subteam^S123>", groups)).toBe("ping @backend");
    expect(slackToPlain("ping <!subteam^S999|@ops>", groups)).toBe("ping @ops");
    expect(slackToPlain("ping <!subteam^S999>", groups)).toBe("ping @group");
    expect(slackToPlain("ping <!subteam^S123|@old>")).toBe("ping @old");
  });
});
