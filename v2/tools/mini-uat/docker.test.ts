import { expect,it } from 'vitest';
import { assertOwnedResources,MINI_UAT_PROJECT } from './docker.js';
it('HK-02 IAM-05 C3 only dedicated labelled containers and volumes may be reused or stopped',()=>{
 const labels={'com.docker.compose.project':MINI_UAT_PROJECT,'hms.synthetic-purpose':'mini-uat-v1'};
 expect(()=>assertOwnedResources([{labels,service:'postgres'},{labels}])).not.toThrow();
 for(const resource of [{labels:{...labels,'com.docker.compose.project':'hms-v2-local'},service:'postgres'},{labels:{'com.docker.compose.project':MINI_UAT_PROJECT},service:'postgres'},{labels,service:'unrelated'}])expect(()=>assertOwnedResources([resource])).toThrow('MINI_UAT_FOREIGN_DOCKER_RESOURCE');
});
