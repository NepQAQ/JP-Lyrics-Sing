import { idbGetAll } from './storage.js';
import { songSummary } from './catalog.js';

self.onmessage=async ()=>{
  try{
    const rows=(await idbGetAll('songs')).map(songSummary);
    self.postMessage({rows});
  }catch(error){ self.postMessage({error:error.message}); }
};
