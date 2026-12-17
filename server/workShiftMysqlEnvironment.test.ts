import { describe, expect, it } from "vitest";
import { getWorkShiftMysqlTestSettings, assertEmptyWorkShiftSchema } from "./test/workShiftMysqlEnvironment";
import { workShiftPendingItems, workShiftSlaPolicies } from "../drizzle/workShiftSchema";

const key="AXE_WORK_SHIFT_MYSQL_TEST_DATABASE_URL";
const settings={NODE_ENV:"test",AXE_RUNTIME_ENV:"homologation",AXE_WORK_SHIFT_MYSQL_TESTS:"true",[key]:"mysql://work_shift_test:synthetic@127.0.0.1:3306/dispatch_work_shift_homologation"};
describe("isolated MySQL work shift homologation guard",()=>{
  it("accepts only explicit disposable test schema",()=>{
    expect(getWorkShiftMysqlTestSettings(settings)).toMatchObject({host:"127.0.0.1",user:"work_shift_test",database:"dispatch_work_shift_homologation",multipleStatements:false});
    expect(()=>assertEmptyWorkShiftSchema("dispatch_work_shift_homologation",0)).not.toThrow();
    expect(()=>assertEmptyWorkShiftSchema("dispatch_work_shift_homologation",1)).toThrow();
  });
  it.each(["mysql://work_shift_test:synthetic@db.example:3306/dispatch_work_shift_homologation","mysql://root:synthetic@127.0.0.1/dispatch_work_shift_homologation","mysql://work_shift_test:synthetic@127.0.0.1/production","mysql://work_shift_test:synthetic@127.0.0.1/dispatch_work_shift_homologation?multipleStatements=true"])("refuses unsafe target %s",url=>{
    expect(()=>getWorkShiftMysqlTestSettings({...settings,[key]:url})).toThrow();
  });
  it("refuses non-test execution",()=>expect(()=>getWorkShiftMysqlTestSettings({...settings,NODE_ENV:"production"})).toThrow());
  it("matches physical columns introduced in migration 0005",()=>{
    expect(workShiftPendingItems.status.name).toBe("status");
    expect(workShiftPendingItems.severity.name).toBe("severity");
    expect(workShiftSlaPolicies.severity.name).toBe("severity");
  });
});
