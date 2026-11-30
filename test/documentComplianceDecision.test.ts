import {test} from "node:test";
import assert from "node:assert/strict";
import {getApplicationDecision} from "../server/driverApplicationReview.js";
const driver={id:"synthetic",status:"active" as const};
const docs=(["driver_license","tlc_license","custom","registration","inspection","insurance"] as const)
  .map(docType=>({driverId:driver.id,docType,status:"verified" as const,fileUrl:"/api/driver-files/synthetic"}));
test("full access needs activation and all required verified documents",()=>{
  assert.equal(getApplicationDecision(driver,docs),"approved");
  assert.equal(getApplicationDecision({...driver,status:"applied"},docs),"pending_review");
  assert.equal(getApplicationDecision(driver,docs.slice(1)),"pending_review");
});
test("suspension, account rejection and document rejection revoke provisional access",()=>{
  for(const status of ["suspended","rejected"] as const)
    assert.equal(getApplicationDecision({...driver,status},docs),"rejected");
  assert.equal(getApplicationDecision(driver,[{...docs[0],status:"rejected"},...docs.slice(1)]),"rejected");
});
