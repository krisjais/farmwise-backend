import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  lookupSoilGridsPh,
  resolveMaharashtraLocation,
  searchVillages,
} from "../../providers/index.js";

describe("SoilGrids & LGD Provider Fixtures (TRD Page 6 & Page 4)", () => {
  it("returns 7.0 pH map_estimate for Sample A (75.30 E, 19.95 N)", () => {
    const res = lookupSoilGridsPh(19.95, 75.30);
    assert.equal(res.status, "OK");
    assert.equal(res.value, 7.0);
    assert.equal(res.rawValue, 70);
    assert.equal(res.kind, "map_estimate");
    assert.deepEqual(res.depthCm, [0, 5]);
    assert.equal(res.resolutionM, 250);
    assert.equal(res.needsFieldConfirmation, true);
  });

  it("returns null with NO_COVERAGE for Sample B (75.34 E, 19.88 N)", () => {
    const res = lookupSoilGridsPh(19.88, 75.34);
    assert.equal(res.status, "NO_COVERAGE");
    assert.equal(res.value, null);
    assert.equal(res.rawValue, -32768);
  });

  it("disambiguates duplicate village names by parent taluka", () => {
    const matches = searchVillages("Pimpri Raja");
    assert.equal(matches.length, 2);
    assert.notEqual(matches[0].talukaNameEn, matches[1].talukaNameEn);
  });

  it("rejects out-of-region coordinates", () => {
    const invalid = resolveMaharashtraLocation(75.30, 19.95); // swapped lat/lon!
    assert.equal(invalid.valid, false);
    assert.equal(invalid.reason, "OUT_OF_PILOT_REGION");
  });
});
