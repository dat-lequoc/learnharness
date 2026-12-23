// Compensate for the height of BOTH the word and its attached pair.
// Finish the lift before traversing. No rotation while the words are in transit.
const ease=(n:number)=>{const t=Math.max(0,Math.min(1,n));return t*t*(3-2*t)};
export function lanes(t:number){
 const rise=ease((t-48.96)/.43)*(1-ease((t-50.43)/.49));
 const travel=ease((t-49.39)/1.04);
 return {rise,travel,catY:-240*rise,dogY:146*rise,catScale:1-.32*rise,dogScale:1-.30*rise};
}
