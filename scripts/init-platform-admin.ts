import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {database} from '../server/db.js';
import {createInitialPlatformAdmin} from '../server/platform-auth.js';

// Trusted interactive bootstrap only. Passwords are never command arguments or printed output.
if(process.env.NODE_ENV==='production' && !process.env.DATABASE_URL)
  throw new Error('生产环境初始化平台管理员必须配置 DATABASE_URL');
if(!process.stdin.isTTY || !process.stdout.isTTY)
  throw new Error('请在终端中交互运行，密码将隐藏输入');

const usingRemoteDb=Boolean(process.env.DATABASE_URL);
if(!usingRemoteDb && !process.env.DATA_DIR)
  process.env.DATA_DIR=fileURLToPath(new URL('../.data/family-api-integration',import.meta.url));

let muted=false;
const output=new Writable({write(chunk,_encoding,done){if(!muted)process.stdout.write(chunk);done();}});
const rl=createInterface({input:process.stdin,output,terminal:true});
async function ask(prompt:string,secret=false) {
  process.stdout.write(prompt);muted=secret;
  try{return await rl.question('');}finally{muted=false;if(secret)process.stdout.write('\n');}
}

let db:Awaited<ReturnType<typeof database>>|undefined;
try {
  if(!usingRemoteDb)console.log('请先停止本地多家庭 API 服务，避免同时打开同一嵌入式数据库。');
  const username=(await ask('管理员账号：')).trim();
  const password=await ask('管理员密码（10～128字符，隐藏输入）：',true);
  const confirmation=await ask('再次输入密码：',true);
  if(password!==confirmation)throw new Error('两次密码不一致，未创建账号');
  if(username.length<3 || username.length>40 || password.length<10 || password.length>128)
    throw new Error('账号须为3～40字符，密码须为10～128字符');
  db=await database(process.env.DATABASE_URL,{multiFamily:true});
  await createInitialPlatformAdmin(db,username,password);
  console.log(usingRemoteDb
    ? '平台管理员已创建，请访问站点 /admin 登录管理后台。'
    : '本地管理员已创建。启动本地服务后访问 http://127.0.0.1:3003/admin 登录。');
}catch(e:any){
  console.error(e.statusCode===409?'平台管理员已存在，未覆盖原账号。':e.message);
  process.exitCode=1;
}finally{
  rl.close();
  await db?.close();
}
