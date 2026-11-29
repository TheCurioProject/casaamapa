import { describe, expect, test } from "vitest";
import { grants } from "@/cala/domain/identity/permissions";
import { chapters, chaptersFor, firstStepsFor } from "@/cala/domain/help/tour";
import { navigation } from "@/cala/features/workspace/navigation";
import type { Permission, Role } from "@/cala/domain/model";

const can = (role: Role) => (permission: Permission) => grants[role].includes(permission);

describe("welcome guide", () => {
  test("every role gets a whole day: welcome first, first steps last", () => {
    for (const role of Object.keys(grants) as Role[]) {
      const list = chaptersFor(can(role));
      expect(list[0].id).toBe("welcome");
      expect(list.at(-1)?.id).toBe("done");
      expect(firstStepsFor(can(role)).length).toBeGreaterThan(0);
      // Only the opening and the end have nothing to explain.
      for (const c of list.slice(1, -1)) expect(c.points.length, `${role} · ${c.id}`).toBeGreaterThan(0);
    }
    expect(chaptersFor(can("owner"))).toHaveLength(chapters.length);
  });

  test("nobody is shown what their role cannot open", () => {
    const ids = chaptersFor(can("housekeeping")).map((c) => c.id);
    expect(ids).not.toContain("money");
    expect(ids).not.toContain("channels");
    expect(ids).not.toContain("messages");
  });

  test("chapters point to real sections and to seconds of their own scene", () => {
    const paths = navigation.map((n) => n.path);
    for (const c of chapters) {
      if (c.path) expect(paths).toContain(c.path);
      for (const p of c.points) {
        expect(p.at[0]).toBeLessThan(p.at[1]);
        expect(p.at[1] * 1000).toBeLessThanOrEqual(c.ms);
      }
    }
  });
});
