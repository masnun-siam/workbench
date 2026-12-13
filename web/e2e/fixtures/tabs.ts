import { homeFixtures } from "./home";
import { pagesFixtures } from "./pages";
import { projectsFixtures } from "./projects";
import { quickNotesFixtures } from "./quick-notes";

/** Every area's fixtures, for specs that open any tab (`shell.spec.ts`). */
export const allTabFixtures = {
  ...homeFixtures,
  ...projectsFixtures,
  ...quickNotesFixtures,
  ...pagesFixtures,
};
