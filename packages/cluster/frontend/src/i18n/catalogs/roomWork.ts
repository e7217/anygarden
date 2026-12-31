export const roomWorkEn = {
  'roomWork.openCount': 'Tasks {{count}}',
  'roomWork.waiting': '{{count}} waiting for you',
  'roomWork.back': 'Back to tasks',
  'roomWork.goal': 'Goal',
  'roomWork.routine': 'Routine',
  'roomWork.running': 'Running',
  'roomWork.lastRunFailed': 'Last run failed',
  'roomWork.nextRun': 'Next run {{time}}',
  'roomWork.runs': 'Runs',
  'roomWork.noRuns': 'No runs yet',
  'roomWork.endedGoals': 'Ended goals',
  'roomWork.autoRoute': 'Assign {{count}} unassigned tasks',
} as const

export const roomWorkKo: Record<keyof typeof roomWorkEn, string> = {
  'roomWork.openCount': '작업 {{count}}',
  'roomWork.waiting': '확인 필요 {{count}}',
  'roomWork.back': '작업 목록으로',
  'roomWork.goal': '목표',
  'roomWork.routine': '루틴',
  'roomWork.running': '실행 중',
  'roomWork.lastRunFailed': '마지막 실행 실패',
  'roomWork.nextRun': '다음 실행 {{time}}',
  'roomWork.runs': '실행',
  'roomWork.noRuns': '아직 실행하지 않음',
  'roomWork.endedGoals': '끝난 목표',
  'roomWork.autoRoute': '담당자 없는 {{count}}건 자동 배정',
}
