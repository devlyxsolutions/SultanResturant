import React from 'react';
import PlaylandCounterView from '../../components/PlaylandCounterView';

export default function ManagerPlaylandRoute() {
  return <PlaylandCounterView embeddedInAdmin={false} portalMode="manager" />;
}
