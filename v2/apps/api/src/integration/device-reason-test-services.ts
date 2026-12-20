import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { personalDataServices, type PersonalDataConfig } from '../personal-data.js';
export const deviceReasonTestConfig: PersonalDataConfig = integrationPersonalDataConfig();
export const deviceReasonTestServices = personalDataServices(deviceReasonTestConfig)!;
