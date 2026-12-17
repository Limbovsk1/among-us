export interface TaskStation {
  id: string;
  name: string;
  room: string;
  x: number;
  y: number;
  done: boolean;
  progress: number;
}

const TASK_SPOTS: Array<Omit<TaskStation, "done" | "progress">> = [
  { id: "cafeteria", name: "Запустить диагностику", room: "СТОЛОВАЯ", x: 1260, y: 620 },
  { id: "medbay", name: "Провести сканирование", room: "МЕДОТСЕК", x: 1050, y: 170 },
  { id: "electrical", name: "Настроить щиток", room: "ЭЛЕКТРООТСЕК", x: 690, y: 650 },
  { id: "weapons", name: "Откалибровать пушку", room: "ОРУЖЕЙНАЯ", x: 2020, y: 300 },
  { id: "reactor", name: "Стабилизировать реактор", room: "РЕАКТОР", x: 320, y: 320 },
  { id: "navigation", name: "Проложить курс", room: "НАВИГАЦИЯ", x: 1975, y: 1150 },
  { id: "admin", name: "Загрузить журнал", room: "АДМИН", x: 1200, y: 1100 },
];

export function createPlayerTasks(rng: () => number): TaskStation[] {
  const first = TASK_SPOTS[0];
  const rest = TASK_SPOTS.slice(1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [first, ...rest.slice(0, 3)].map((task) => ({ ...task, done: false, progress: 0 }));
}
