import { cleanEnv, port, str } from 'envalid'

function loadEnv() {
  return cleanEnv(process.env, {
    NODE_ENV: str({ choices: ['development', 'test', 'production'], default: 'development' }),
    PORT: port({ default: 4400 }),
    HOST: str({ default: '127.0.0.1' }),
    WORKSPACE_ROOT: str({ default: process.cwd() }),
    WORKSPACE_REGISTRY_PATH: str({ default: '' }),
    PLUGINS_HOME_DIR: str({ default: '' }),
    PATH: str({ default: '' }),
  })
}

export type Env = ReturnType<typeof loadEnv>

export let env: Env = loadEnv()

export function reloadEnv(): Env {
  env = loadEnv()
  return env
}
