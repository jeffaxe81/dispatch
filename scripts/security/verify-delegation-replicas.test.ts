import { describe,it,expect } from 'vitest';
import { verifyReplicas } from './verify-delegation-replicas';
const a={id:'a',AXE_RUNTIME_ENV:'homologation',AXE_DEPLOYMENT_STAGE:'homologation',AXE_DELEGATION_HOMOLOGATION_ENABLED:'true'};
describe('replica configuration preflight',()=>{
 it('accepts consistent isolated replicas',()=>expect(verifyReplicas([a,{...a,id:'b'}])).toEqual({replicas:2,consistent:true}));
 it('rejects divergent flags',()=>expect(()=>verifyReplicas([a,{...a,id:'b',AXE_DELEGATION_HOMOLOGATION_ENABLED:'false'}])).toThrow());
 it('rejects blocked configuration',()=>expect(()=>verifyReplicas([a,{...a,id:'b',AXE_RUNTIME_ENV:'production'}])).toThrow());
 it('rejects duplicates and missing replicas',()=>{expect(()=>verifyReplicas([a,a])).toThrow();expect(()=>verifyReplicas([a])).toThrow();});
 it('rejects implicit settings',()=>expect(()=>verifyReplicas([a,{id:'b'}])).toThrow());
});
