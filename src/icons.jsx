import React from 'react';

const paths = {
  crop: 'M9 3H5a2 2 0 0 0-2 2v4m12-6h4a2 2 0 0 1 2 2v4M3 15v4a2 2 0 0 0 2 2h4m12-6v4a2 2 0 0 1-2 2h-4',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3',
  eraser: 'm6 19-3-3a2 2 0 0 1 0-3l9-9a2 2 0 0 1 3 0l6 6a2 2 0 0 1 0 3l-6 6H6zm1-10 9 9m-2 1h8',
  brush: 'M13 13c2 1 3 3 1 5-2 3-6 3-10 2 2-1 2-3 3-5 1-2 4-3 6-2Zm0 0 5-9a2 2 0 0 1 3 2l-5 9',
  undo: 'm8 5-5 5 5 5m-5-5h11a5 5 0 0 1 0 10h-3',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  save: 'M4 3h13l4 4v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm3 0v6h10V3M7 21v-8h10v8',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5',
  spark: 'M12 2c0 6 4 10 10 10-6 0-10 4-10 10 0-6-4-10-10-10 6 0 10-4 10-10zM20 2v4m-2-2h4',
  eye: 'M2 12s3-6 10-6 10 6 10 6-3 6-10 6S2 12 2 12zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  eyeOff: 'm3 3 18 18M10 6c7-1 11 4 12 6a13 13 0 0 1-4 4M6 7a14 14 0 0 0-4 5c3 5 8 7 13 5',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  fit: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5m4-9h10v10H7z',
  rotate: 'M3 11a9 9 0 1 1 2.6 7m-2.6-7V5m0 6h6',
  x: 'm6 6 12 12m0-12L6 18',
  check: 'm4 12 5 5 11-11',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
  sliders: 'M4 7h16m-16 10h16M9 4v6m6 4v6',
};
export function Icon({ name, size = 18 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
