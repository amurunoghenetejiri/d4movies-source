import { defineEventHandler } from 'h3';
import { deliver } from '../utils/delivery';

export default defineEventHandler(deliver);
