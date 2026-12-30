import type { SessionConfigOption } from '@agentclientprotocol/sdk'

export const BACKGROUND_JOBS_CONFIG_ID = 'background_jobs'
export const STOP_ALL_JOBS = 'all'
const RUNNING = 'running'

export type BackgroundJob = { id: string; name: string }

export function buildBackgroundJobsOption(jobs: BackgroundJob[]): SessionConfigOption | null {
  if (!jobs.length) return null
  const stop = jobs.map(({ id, name }) => ({ value: id, name, description: `Stops ${name}.` }))
  if (jobs.length > 1)
    stop.push({ value: STOP_ALL_JOBS, name: 'All jobs', description: 'Stops every background job in this thread.' })
  return {
    type: 'select',
    id: BACKGROUND_JOBS_CONFIG_ID,
    name: 'Background jobs',
    // Not a speed: takes Zed's empty speed slot so it stays in the composer bar (AGENTS.md#client-information).
    category: 'speed',
    description: 'Background jobs running in this thread. Pick one to stop it.',
    currentValue: RUNNING,
    options: [
      {
        group: RUNNING,
        name: 'Running',
        options: [
          {
            value: RUNNING,
            name: jobs.length === 1 ? '1 job' : `${jobs.length} jobs`,
            description: 'Leaves every job running.'
          }
        ]
      },
      { group: 'stop', name: 'Stop', options: stop }
    ]
  }
}
