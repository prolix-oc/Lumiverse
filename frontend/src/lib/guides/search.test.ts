import { expect, test } from 'bun:test'
import { indexGuides, rankGuides } from './search'

test('ranks title, path, and body matches and requires each query term', () => {
  const guides = indexGuides([
    { path: 'other.md', title: 'Other', searchText: 'Configure a chat profile here.' },
    { path: 'settings/chat-profiles.md', title: 'Connection settings' },
    { path: 'chat.md', title: 'Chat' },
    { path: 'profiles.md', title: 'Chát Profile' },
  ])
  const ranked = rankGuides(guides, ' Chát profile ')
  expect(ranked.map((guide) => guide.path)).toEqual([
    'profiles.md', 'settings/chat-profiles.md', 'other.md',
  ])
  expect(ranked[2].snippet).toContain('Configure a chat profile here')
  expect(rankGuides(guides, 'chat config').map((guide) => guide.path)).toEqual(['other.md'])
  expect(rankGuides(guides, '   ')).toEqual([])
})

test('shows a Korean result snippet around the matched text', () => {
  const searchText = '공유 설정을 열고 최근 메시지 분석 유예를 변경하세요.'
  const guides = indexGuides([{ path: 'memory.md', title: '메모리', searchText }])

  expect(rankGuides(guides, '최근 메시지')[0]?.snippet).toBe(searchText)
})
