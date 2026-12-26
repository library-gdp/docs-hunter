const paths = {
  chevron: 'M6 9l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  directory: 'M2 6a2 2 0 012-2h6l2 3h8a2 2 0 012 2v10H2z',
  panel: 'M3 4h18v16H3zM9 4v16M16 9l-3 3 3 3',
  repo: 'M5 18V5a2 2 0 012-2h12v18H7a2 2 0 010-4h12M9 7h6',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0zm-2 5 6 6',
  link: 'M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-2 2M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l2-2',
  book: 'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  workflow: 'M3 3h7v7H3zM14 14h7v7h-7zM6 10v5q0 3 3 3h5',
  source: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h5',
  check: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0zM7 12l3 3 7-7',
  time: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0zM12 6v6l4 2',
}

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}
