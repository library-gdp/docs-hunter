import './style.css'
import type { ReactNode } from 'react'

export const metadata = { title: 'docs-hunter' }

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  )
}
