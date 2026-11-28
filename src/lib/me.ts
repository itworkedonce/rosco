/** /api/me — local designer identity. */
export interface Me {
  id: string
  name: string
  email: string
  image?: string
  admin: boolean
  plan: 'free' | 'team'
  billing: boolean
  feedback?: boolean
  impersonating?: { byName: string }
}

const LOCAL_ME: Me = {
  id: 'local',
  name: 'Local Designer',
  email: 'local@localhost',
  admin: false,
  plan: 'free',
  billing: false,
}

export function currentMe(): Me {
  return LOCAL_ME
}

export function offersUpgrade(_me: Me | null | undefined): boolean {
  return false
}

export function loadMe(_key: string): Promise<Me> {
  return Promise.resolve(LOCAL_ME)
}

export function useMe(_userId: string | undefined): Me {
  return LOCAL_ME
}
