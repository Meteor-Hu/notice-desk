let d='';
process.stdin.on('data',c=>d+=c).on('end',()=>{
  let o; try{o=JSON.parse(d)}catch{console.log('RAW:',d.slice(0,200));return}
  const keys=process.argv.slice(2);
  const out={};
  for(const k of keys){
    const v=k.split('.').reduce((a,p)=>a==null?a:a[p],o);
    out[k]=Array.isArray(v)?v.length:v;
  }
  console.log(JSON.stringify(out));
});
