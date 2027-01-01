'use strict';

var Service = require('webos-service');
var discoverPcs = require('./tv-discovery').discoverPcs;
var service = new Service('local.cinevault.tv.discovery');
var search;

service.register('find', function (message) {
  if (!search) {
    search = discoverPcs({ hint: message.payload && message.payload.savedAddress });
    search.then(function () { search = null; }, function () { search = null; });
  }
  search.then(function (servers) {
    message.respond({ returnValue: true, servers: servers });
  }, function () {
    message.respond({ returnValue: false, errorText: 'Could not find PCs' });
  });
});
