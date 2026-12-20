import type { TestProject } from 'vitest/node';
import { seedSyntheticStaff } from '@hms/uat-data';
import { prepareTestDatabase } from '@hms/db/testing';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const database = await prepareTestDatabase();
  try { await seedSyntheticStaff(database.db); } catch (error) { await database.close(); throw error; }
  project.provide('databaseUrl', database.connectionString);
  return () => database.close();
}
