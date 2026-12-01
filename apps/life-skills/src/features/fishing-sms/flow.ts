import type { FishingSmsProgress } from './contract.ts';

const firstPrompt = 'Fishing Academy trips for boys ages 9-17. Adult parent/guardian? Reply YES to save your answers and receive texts about this inquiry. HELP for the owner. STOP to opt out.';
const prompts: Record<FishingSmsProgress['phase'],string> = {
  adult: firstPrompt,
  name: 'What name should Fishing Academy use for you? Please reply with your name only.',
  area: 'Which city or pickup area works for your family? Please send only the city or area.',
  dates: 'Which dates might work? Reply with possible dates, or DONE to skip. This is a free request.',
  complete: 'Your free Fishing Academy inquiry is saved. The owner can follow up about this request. No seat or payment is confirmed. Reply STOP to opt out.',
  declined: 'An adult parent or guardian may text FISHING to start an inquiry.',
  manual: '',
};
const stopWords = new Set(['STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','REVOKE','OPT OUT','OPTOUT']);
const cleanAnswer = (raw:string,max:number) => {
  const value=raw.trim();
  return value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value : null;
};
const newProgress = ():FishingSmsProgress => ({
  phase:'adult', adultConfirmed:false, name:null, area:null, dates:null, stopped:false, resumeRequired:false, needsOwner:false,
});
export function smsKeyword(raw:string):string { return raw.trim().toUpperCase(); }
export function isFishingSmsStop(raw:string):boolean { return stopWords.has(smsKeyword(raw)); }
export function fishingSmsCanReply(s:FishingSmsProgress):boolean {
  return s.phase === 'complete' && s.adultConfirmed && !s.stopped && !s.resumeRequired;
}
type Step = { progress:FishingSmsProgress; reply:string|null };
/** Null ignores unrelated traffic. The transcript is never kept; only accepted answers enter the intake. */
export function stepFishingSms(previous:FishingSmsProgress|null, raw:string, manualOnly=false):Step|null {
  const word=smsKeyword(raw);
  if (!previous) {
    if (word!=='FISHING') return null;
    return manualOnly ? {progress:{...newProgress(),phase:'manual'},reply:null} : {progress:newProgress(),reply:firstPrompt};
  }
  if (isFishingSmsStop(raw)) return {progress:{...previous,stopped:true,resumeRequired:true,needsOwner:false},reply:null};
  if (previous.stopped) {
    if (word!=='START') return null;
    return {progress:{...previous,stopped:false,resumeRequired:true},reply:manualOnly?null:'To continue your Fishing Academy inquiry, reply FISHING. STOP to opt out.'};
  }
  if (word==='HELP') {
    if (previous.resumeRequired || previous.needsOwner || previous.phase==='declined') return null;
    const progress={...previous,needsOwner:true};
    const reply=manualOnly || previous.phase==='manual' ? null :
      'Your request for a personal reply is saved for the Fishing Academy owner. Text FISHING to return to your inquiry, or STOP to opt out.';
    return {progress,reply};
  }
  if (manualOnly) return word==='FISHING' ? {progress:{...previous,phase:'manual',resumeRequired:false},reply:null} : null;
  if (previous.phase==='manual') return word==='FISHING' ? {progress:newProgress(),reply:firstPrompt} : null;
  if (word==='FISHING') {
    const progress=previous.phase==='declined' ? newProgress() : {...previous,resumeRequired:false,needsOwner:false};
    return {progress,reply:prompts[progress.phase]};
  }
  if (previous.resumeRequired || previous.needsOwner || word==='START' || previous.phase==='complete' || previous.phase==='declined') return null;
  let progress: FishingSmsProgress;
  switch (previous.phase) {
    case 'adult':
      if (word==='NO') progress={...previous,phase:'declined'};
      else if (word==='YES') progress={...previous,phase:'name',adultConfirmed:true};
      else return {progress:previous,reply:'Please reply YES if you are an adult parent/guardian and agree to save these answers and receive texts about this inquiry, NO to finish, or STOP to opt out.'};
      break;
    case 'name':
    case 'area': {
      const value=cleanAnswer(raw,100);
      if (!value || word==='DONE') return {progress:previous,reply:prompts[previous.phase]};
      progress={...previous,[previous.phase]:value,phase:previous.phase==='name'?'area':'dates'};
      break;
    }
    case 'dates': {
      const value=word==='DONE'?null:cleanAnswer(raw,200);
      if (!value && word!=='DONE') return {progress:previous,reply:prompts.dates};
      progress={...previous,phase:'complete',dates:value};
      break;
    }
  }
  return {progress,reply:prompts[progress.phase]};
}
