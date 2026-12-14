// Root URL keeps kuromoji's relative dict/ requests inside the APK assets.
importScripts('./lib/kuromoji.js');
const moduleReady=import('./js/analyzer.js').catch(()=>null);
self.onmessage=async ({data:{id,kind,payload,dict}})=>{
  try{
    const analyzer=await moduleReady;
    if(!analyzer){ self.postMessage({id,unsupported:true}); return; }
    if(dict) analyzer.setUserDict(dict);
    let value;
    switch(kind){
      case 'ready': value=await analyzer.ensureTokenizer(); break;
      case 'forms': value=await analyzer.dictionaryForms(payload); break;
      case 'titles': value=await analyzer.titleReadingsFor(payload); break;
      case 'line': value=await analyzer.analyzeText(payload.src,payload); break;
      default: throw new Error('未知分析请求');
    }
    self.postMessage({id,value});
  }catch(error){ self.postMessage({id,error:error.message}); }
};
