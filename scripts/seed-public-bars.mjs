import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {publicFile,refreshPublic} from '../market-data/public-bars.mjs';
if (!process.env.GUANLAN_DATA_DIR) throw Error('请指定服务数据目录 GUANLAN_DATA_DIR');
const root=path.resolve(process.env.GUANLAN_DATA_DIR);
process.umask(0o077);
mkdirSync(root,{recursive:true,mode:0o700});
console.log(await refreshPublic(publicFile(root),{initial:true}));
