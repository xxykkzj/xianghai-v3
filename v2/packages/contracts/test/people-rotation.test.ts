import { expect,it } from 'vitest';
import { IdentityRotationInputSchema } from '../src/people.js';
const after='00000000-0000-4000-8000-000000000001';
it('IDC-02 every rotation continuation is bound to the key version of its previous batch',()=>{expect(IdentityRotationInputSchema.safeParse({reason:'合成继续',after}).success).toBe(false);expect(IdentityRotationInputSchema.parse({reason:'合成继续',after,expectedKeyVersion:'key-v2'})).toMatchObject({after,expectedKeyVersion:'key-v2'});});
it('IDC-02 first rotation may use the current key but supplied expected versions must be valid identifiers',()=>{expect(IdentityRotationInputSchema.safeParse({reason:'合成开始'}).success).toBe(true);expect(IdentityRotationInputSchema.safeParse({reason:'合成开始',expectedKeyVersion:'key-v2'}).success).toBe(true);for(const expectedKeyVersion of ['', 'key version', '../key','key\n'])expect(IdentityRotationInputSchema.safeParse({reason:'合成开始',expectedKeyVersion}).success).toBe(false);});
