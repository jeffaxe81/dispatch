import path from "node:path";
import { defineConfig } from "vitest/config";
const root=path.resolve(import.meta.dirname);
export default defineConfig({
  root,
  resolve:{alias:{"@":path.resolve(root,"client","src"),"@shared":path.resolve(root,"shared"),"@assets":path.resolve(root,"attached_assets")}},
  test:{
    environment:"node",
    include:["server/workShiftOperations.mysql-homologation.ts"],
    fileParallelism:false,minWorkers:1,maxWorkers:1,
    testTimeout:30000,hookTimeout:120000,reporters:["verbose","junit"],
    outputFile:{junit:"artifacts/work-shift-mysql/junit.xml"},
  },
});
