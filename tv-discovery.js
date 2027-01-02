'use strict';

// Shared by the desktop server and the webOS discovery service.
var dgram = require('dgram');
var os = require('os');
var net = require('net');
var randomBytes = require('crypto').randomBytes;

var PORT = 47831;
var REQUEST = /^CINEVAULT_DISCOVER\/1 ([a-f0-9]{24})$/;
var toBuffer = Buffer.from || function (value) { return new Buffer(value); };
var RESPONSE = /^CINEVAULT_SERVER\/1 ([a-f0-9]{24}) ([a-f0-9-]{36}) ([A-Za-z0-9 ._-]{1,48})$/;

function privateIPv4(address) {
  return net.isIPv4(address) && /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(address);
}

function tvServerInfo(id, hostname) {
  var name = (hostname || os.hostname()).replace(/[^A-Za-z0-9 ._-]/g, ' ').trim().slice(0, 48);
  return { id: id, name: name || 'CineVault PC' };
}

function listenForTvDiscovery(port, info) {
  return new Promise(function (resolve) {
    var socket = dgram.createSocket('udp4');
    var budget = 0;
    var refill = 0;
    var ready = false;
    socket.on('error', function () {
      socket.close();
      if (!ready) resolve(null);
    });
    socket.on('message', function (data, peer) {
      if (data.length !== 45 || !privateIPv4(peer.address)) return;
      var request = REQUEST.exec(data.toString('utf8'));
      if (!request) return;
      if (Date.now() >= refill) {
        refill = Date.now() + 1000;
        budget = 32;
      }
      if (budget <= 0) return;
      budget--;
      var reply = toBuffer('CINEVAULT_SERVER/1 ' + request[1] + ' ' + info.id + ' ' + info.name);
      socket.send(reply, 0, reply.length, peer.port, peer.address, function () {});
    });
    socket.bind(port, function () {
      ready = true;
      resolve(socket);
    });
  });
}

function broadcastAddresses() {
  var addresses = { '255.255.255.255': true };
  var interfaces;
  try { interfaces = os.networkInterfaces(); } catch (_error) { return Object.keys(addresses); }
  Object.keys(interfaces).forEach(function (name) {
    (interfaces[name] || []).forEach(function (entry) {
      if (entry.internal || !privateIPv4(entry.address) || !net.isIPv4(entry.netmask)) return;
      var masks = entry.netmask.split('.');
      var broadcast = entry.address.split('.').map(function (octet, i) {
        return Number(octet) | (255 ^ Number(masks[i]));
      }).join('.');
      if (privateIPv4(broadcast)) addresses[broadcast] = true;
    });
  });
  return Object.keys(addresses);
}

function discoverPcs(options) {
  options = options || {};
  return new Promise(function (resolve) {
    var socket = dgram.createSocket('udp4');
    var nonce = randomBytes(12).toString('hex');
    var request = toBuffer('CINEVAULT_DISCOVER/1 ' + nonce);
    var port = options.port || PORT;
    var destinations = options.targets || broadcastAddresses();
    if (typeof options.hint === 'string' && privateIPv4(options.hint) && destinations.indexOf(options.hint) < 0) {
      destinations.push(options.hint);
    }
    var servers = Object.create(null);
    var finished = false;
    var repeat;
    var deadline = setTimeout(finish, options.timeout || 1700);

    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearTimeout(repeat);
      socket.close();
      resolve(Object.keys(servers).map(function (address) { return servers[address]; }));
    }

    socket.on('error', finish);
    socket.on('message', function (data, peer) {
      if (data.length > 132 || peer.port !== port || !privateIPv4(peer.address)) return;
      var reply = RESPONSE.exec(data.toString('utf8'));
      if (!reply || reply[1] !== nonce || Object.keys(servers).length >= 16) return;
      servers[reply[2]] = { address: peer.address, id: reply[2], name: reply[3] };
    });
    socket.bind(0, function () {
      if (finished) return;
      try { socket.setBroadcast(true); } catch (_error) { finish(); return; }
      function ping() {
        destinations.forEach(function (address) {
          socket.send(request, 0, request.length, port, address, function () {});
        });
      }
      ping();
      repeat = setTimeout(ping, 500);
    });
  });
}

module.exports = { privateIPv4: privateIPv4, discoverPcs: discoverPcs, listenForTvDiscovery: listenForTvDiscovery, tvServerInfo: tvServerInfo };
