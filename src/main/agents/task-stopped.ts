export class TaskStopped extends Error {
  constructor() {
    super('This task was stopped. Do not automatically retry the request.');
    this.name = 'TaskStopped';
  }
}
