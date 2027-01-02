'use strict';

var Service = require('webos-service');
var discovery = require('./tv-discovery');
var requestTicket = require('./tv-reconnect').requestTicket;
var service = new Service('local.cinevault.tv.discovery');
var search;

service.register('find', function (message) {
  if (!search) {
    search = discovery.discoverPcs({ hint: message.payload && message.payload.savedAddress });
    search.then(function () { search = null; }, function () { search = null; });
  }
  search.then(function (servers) {
    message.respond({ returnValue: true, servers: servers });
  }, function () {
    message.respond({ returnValue: false, errorText: 'Could not find PCs' });
  });
});

service.register('reconnect', function (message) {
  var payload = message.payload || {};
  if (message.sender !== 'local.cinevault.tv') {
    message.respond({ returnValue: false, errorText: 'CineVault app required' });
    return;
  }
  requestTicket(payload.address, discovery.PORT, payload.id, payload.secret).then(function (ticket) {
    message.respond({ returnValue: true, ticket: ticket });
  }, function () {
    message.respond({ returnValue: false, errorText: 'Could not reconnect' });
  });
});
