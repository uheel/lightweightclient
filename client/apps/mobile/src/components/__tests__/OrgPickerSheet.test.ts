import { describe, expect, it } from "vitest";
import type { OrgNode } from "@radar/core/runtime";
import { filterOrgItems, flattenOrgTree } from "../OrgPickerSheet";

const SAMPLE_TREE: OrgNode[] = [
  {
    key: "root",
    value: "root",
    title: "华康集团总部",
    orgType: 1,
    children: [
      {
        key: "bj",
        value: "bj",
        title: "北京分公司",
        orgType: 2,
        children: [
          { key: "bj-cy", value: "bj-cy", title: "朝阳养护院", orgType: 3 },
          { key: "bj-hd", value: "bj-hd", title: "海淀护理中心", orgType: 3 },
        ],
      },
      {
        key: "sh",
        value: "sh",
        title: "上海分公司",
        orgType: 2,
        children: [
          { key: "sh-cy", value: "sh-cy", title: "朝阳社区照料站", orgType: 3 },
          { key: "sh-pd", value: "sh-pd", title: "浦东康复院", orgType: 3 },
        ],
      },
    ],
  },
];

describe("OrgPickerSheet helpers", () => {
  const flat = flattenOrgTree(SAMPLE_TREE);

  it("flattens org tree with accurate depth and ancestor paths", () => {
    expect(flat.map((x) => [x.node.value, x.depth, x.pathText, x.isRoot])).toEqual([
      ["root", 0, "", true],
      ["bj", 1, "华康集团总部", false],
      ["bj-cy", 2, "华康集团总部 / 北京分公司", false],
      ["bj-hd", 2, "华康集团总部 / 北京分公司", false],
      ["sh", 1, "华康集团总部", false],
      ["sh-cy", 2, "华康集团总部 / 上海分公司", false],
      ["sh-pd", 2, "华康集团总部 / 上海分公司", false],
    ]);
  });

  it("returns all items when search query is blank", () => {
    expect(filterOrgItems(flat, "   ")).toHaveLength(flat.length);
  });

  it("ranks direct title match ahead of descendant ancestor-path matches", () => {
    const res = filterOrgItems(flat, "北京");
    expect(res.map((x) => x.node.value)).toEqual(["bj", "bj-cy", "bj-hd"]);
  });

  it("supports space-separated multi-keyword filtering across ancestor and title", () => {
    const res = filterOrgItems(flat, "上海 朝阳");
    expect(res.map((x) => x.node.value)).toEqual(["sh-cy"]);
  });

  it("ranks exact title match first", () => {
    const res = filterOrgItems(flat, "朝阳养护院");
    expect(res.map((x) => x.node.value)).toEqual(["bj-cy"]);
  });
});
