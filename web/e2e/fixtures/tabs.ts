import { homeFixtures } from "./home";
import { pagesFixtures } from "./pages";
import { projectsFixtures } from "./projects";
import { quickNotesFixtures } from "./quick-notes";
import { runsFixtures } from "./runs";

/** Every area's fixtures, for specs that open any tab (`shell.spec.ts`). */
export const allTabFixtures = {
  ...homeFixtures,
  ...projectsFixtures,
  ...quickNotesFixtures,
  ...pagesFixtures,
  ...runsFixtures,
};
