export function LakeIllustration() {
  return (
    <svg className="lake-art" viewBox="0 0 520 320" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#bdd9ce"/><stop offset=".65" stopColor="#ffe8bb"/>
        </linearGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="#a7ccbe"/><stop offset="1" stopColor="#568d86"/>
        </linearGradient>
        <path id="pine" d="M0 0 5 17 2 16 10 30 5 29 14 44 9 42 17 58 2 56 2 69H-2V56L-17 58 -9 42 -14 44 -5 29 -10 30 -2 16 -5 17Z"/>
      </defs>
      <path fill="url(#sky)" d="M0 0h520v320H0z"/>
      <circle cx="318" cy="132" r="57" fill="#fff3ce"/>
      <g stroke="#fff8dc" strokeLinecap="round" opacity=".74">
        <path strokeWidth="5" d="M78 105h110m-45-9h72m154-21h70m-40-7h56"/>
        <path strokeWidth="2" d="M222 116h59m79-21h68m22 0h36"/>
      </g>
      <path fill="#97b5a4" d="m0 173 131-61 28 12 33-12 91 51 46-18 36 11 103-62 52 12v111H0Z"/>
      <path fill="#638f82" d="m0 178 100-26 87 9 37-12 75 34 39-10 46-25 30 4 106-49v107H0Z"/>
      <path fill="#3c726a" d="m0 163 91 6 42-11 82 12 70 26 69-14 115-38 51 22v42H0Z"/>
      <path fill="url(#water)" d="M0 197h520v123H0z"/>
      <path stroke="#fce8b3" strokeWidth="2.5" strokeLinecap="round" d="M278 199h76m-45 6h31m-50 6h44m-27 6h48m-77 9h46m-18 8h28m-11 13h20m-60 10h38m-13 15h21"/>
      <path stroke="#e1edde" strokeWidth="1.5" d="M123 212h116m-36 13h53m-84 23h76m104-16h36m-178 42h48m-51 12h86"/>
      <path fill="#255751" d="M327 212q18-13 37-15l26-17 41-8 89-36v84Z"/>
      <g fill="#194941">
        {[362,373,383,446,453,475,485,499,513].map((x,i) =>
          <use key={x} href="#pine" transform={`translate(${x} ${169-i*8}) scale(${.45+i*.09})`} />)}
      </g>
      <g transform="translate(411 83)">
        <path fill="#fff1cf" d="M-9 28H9l7 66h-32Z"/>
        <path fill="#c3aa85" d="M4 28h5l7 66H7Z"/>
        <path fill="#a55339" d="M-11 46h22l2 16h-26Z"/>
        <path fill="#213e39" d="M-14 26h28v5h-28zM-12 13 0 4l12 9ZM-8 13H8v13H-8ZM-3 81h6v13h-6ZM-2 35h4v7h-4Z"/>
        <path fill="#ffdc84" d="M-5 15H5v9H-5Z"/>
        <path stroke="#213e39" strokeWidth="2" d="M0 0v8m-13 12v8m26-8v8m-26-6h26"/>
      </g>
      <path stroke="#264d46" strokeWidth="2" strokeLinecap="round" d="M236 71q8 0 12 6 3-8 12-9m12-14q6 0 9 4 3-6 9-6m-18 35q4 0 7 4 3-4 7-5"/>
      <path fill="#143f3c" d="M520 233Q420 262 395 285L287 320H520Z"/>
      <g fill="#143f3c">
        {[[417,238,.63],[439,210,.99],[461,189,1.25],[488,143,1.8],[516,112,2.2]].map(([x,y,k]) =>
          <use key={x} href="#pine" transform={`translate(${x} ${y}) scale(${k})`} />)}
      </g>
    </svg>
  );
}
