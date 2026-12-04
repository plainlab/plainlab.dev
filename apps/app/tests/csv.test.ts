import { describe, expect, it } from "vitest";
import { csvCell, parseCsv, toCsv } from "../src/rra/csv";

describe("parseCsv", () => {
  it("reads quoted cells with commas, quotes and newlines", () => {
    expect(parseCsv('a,"b, c","say ""hi""","line\nbreak"\r\n1,2,3,4')).toEqual([["a", "b, c", 'say "hi"', "line\nbreak"], ["1", "2", "3", "4"]]);
  });
  it("strips a BOM, accepts CR/LF/CRLF and drops blank lines", () => {
    expect(parseCsv("﻿x,y\r\n\r\n1,2\n3,4\r5,6\n\n")).toEqual([["x", "y"], ["1", "2"], ["3", "4"], ["5", "6"]]);
  });
  it("keeps empty cells", () => {
    expect(parseCsv("a,,c\n,,")).toEqual([["a", "", "c"], ["", "", ""]]);
  });
});

describe("toCsv", () => {
  it("quotes only when needed and round-trips", () => {
    const rows = [["name", "note"], ["Sam", 'He said "ok", then left\nlater'], ["", null]];
    const text = toCsv(rows);
    expect(text).toBe('name,note\r\nSam,"He said ""ok"", then left\nlater"\r\n,\r\n');
    expect(parseCsv(text)).toEqual([["name", "note"], ["Sam", 'He said "ok", then left\nlater'], ["", ""]]);
  });
  it.each(["=HYPERLINK(\"x\")", "+1", "-2+3", "@SUM(A1)", "\tx"])("neutralises formula-looking cell %s", (v) => {
    expect(csvCell(v).replace(/^"/, "").startsWith("'")).toBe(true);
  });
});

describe("numbers", () => {
  it("writes negative numbers as numbers", () => {
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell("-3")).toBe("'-3");
  });
});
