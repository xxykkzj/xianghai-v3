/** Compare only complete identities already known in this operation. This is not a passport-format detector. */
export function containsKnownIdentityText(value:string,knownNumbers:readonly string[]):boolean{
 const compact=(text:string)=>text.normalize('NFKC').toUpperCase().replace(/[\s\u200B-\u200D\uFEFF\-\u2010-\u2015\u2212]/gu,'');
 const text=compact(value);
 return knownNumbers.some(number=>{const known=compact(number);return known.length>=5&&/^[A-Z0-9]+$/u.test(known)&&text.includes(known);});
}
