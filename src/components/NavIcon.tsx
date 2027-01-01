/** One small line drawing per sidebar entry, so a list is found by shape before it is read. */
const paths = {
  today: "M2 4h12v10H2zM2 7h12M5 2v3M11 2v3",
  morningRoutine: "M2 12h12M5 12a3 3 0 0 1 6 0M8 3v3M3 7l1.500 1.500M13 7l-1.500 1.500",
  eveningClose: "M13 9.500A5.500 5.500 0 0 1 6.500 3 5.500 5.500 0 1 0 13 9.500z",
  pomodoro: "M8 3a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11zM8 6v3l2 1M6 1.500h4",
  timeAllocation: "M3 2h10M3 14h10M4 2c0 5 8 7 8 12M12 2c0 5-8 7-8 12",
  assistant: "M2 3h12v8H7l-3 3v-3H2z",
  gtdInbox: "M2 9l2-6h8l2 6v4H2zM2 9h4l1 2h2l1-2h4",
  nextActions: "M3 8h9M9 4l4 4-4 4",
  scheduled: "M2 4h12v10H2zM2 7h12M10 9.500l-3 3L5.500 11",
  projects: "M2 4h4l2 2h6v7H2z",
  waitingFor: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 5v3h3",
  somedayMaybe: "M6 12h4M6.500 14h3M8 2a4 4 0 0 0-2 7.500V11h4V9.500A4 4 0 0 0 8 2z",
  recurrences: "M3 8a5 5 0 0 1 9-3M13 8a5 5 0 0 1-9 3M12 2v3H9M4 14v-3h3",
  references: "M4 2h8v12l-4-3-4 3z",
  completed: "M3 8.500l3 3 7-7",
  gtdHealth: "M1.500 8h3l2-5 3 10 2-5h3",
  week: "M2 3h12v10H2zM6 3v10M10 3v10",
  midWeek: "M2 3h12v10H2zM8 3v10",
  month: "M2 3h12v11H2zM2 6h12M2 10h12M6 6v8M10 6v8",
  year: "M2 14h12M4 14V9M8 14V3M12 14V6",
  yearPlan: "M3 2h10v12H3zM5.500 5.500l1 1 2-2M5.500 10.500l1 1 2-2M10 6h1.500M10 11h1.500",
  annualGoals: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  weight: "M2.5 3h11v11h-11zM5 5.5h6l-1 3H6zM8 8.5l.8-2",
  principles:
    "M8 2l1.800 3.800 4.200.6-3 2.900.7 4.200L8 11.500l-3.700 2 .7-4.200-3-2.900 4.200-.6z",
  journal: "M3 2h10v12H3zM6 2v12M8 6h3",
  finances: "M2 4h12v8H2zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  sync: "M3 7a5 5 0 0 1 9-1.500M13 9a5 5 0 0 1-9 1.500M12 2v4H8M4 14v-4h4",
  settings: "M2 5h7M13 5h1M2 11h1M7 11h7M11 3v4M5 9v4",
} as const;

export type NavIconName = keyof typeof paths;

export const NavIcon = ({ name }: { name: NavIconName }) => (
  <svg className="nav__icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
);
