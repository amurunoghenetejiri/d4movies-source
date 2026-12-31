import { defineEventHandler } from 'h3';
import { connect } from '../../utils/tracker';

export default defineEventHandler(event => connect(event, 'trakt'));
