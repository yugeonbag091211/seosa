'use strict';
// Exercise the installed AWS SDK serializer, not a real bucket or credential.
const assert=require('node:assert/strict');
const {S3Client,PutObjectCommand}=require('@aws-sdk/client-s3');
const seen=[];
const s3=new S3Client({region:'auto',endpoint:'https://example.invalid',forcePathStyle:true,
  credentials:{accessKeyId:'test',secretAccessKey:'test'},maxAttempts:1,
  requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
  requestHandler:{async handle(req){seen.push(req.headers);return{response:{statusCode:200,headers:{etag:'"test"'},body:require('node:stream').Readable.from([])}};},destroy(){}}
});
(async()=>{
  const base={Bucket:'seosa-price-history',Key:'public-cache/v1/preview/init.json',Body:Buffer.from('{}'),Metadata:{'generated-at':'123'}};
  await s3.send(new PutObjectCommand({...base,IfNoneMatch:'*'}));
  await s3.send(new PutObjectCommand({...base,IfMatch:'"test"'}));
  assert.equal(seen[0]['if-none-match'],'*');
  assert.equal(seen[1]['if-match'],'"test"');
  assert.equal(seen[0]['x-amz-meta-generated-at'],'123');
  console.log('AWS SDK conditional write serialization: PASS (no network)');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>s3.destroy());
