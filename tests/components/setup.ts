import '../../src/app.css';
import { afterEach } from 'vitest';
import { init } from '../../src/hooks.client';
import { hydration } from '../../src/lib/hydration.svelte';
import { closePage } from './kit/site';

document.documentElement.lang = 'en';
await init();
// The root layout's part, which no test here mounts.
hydration.done = true;

afterEach(closePage);
