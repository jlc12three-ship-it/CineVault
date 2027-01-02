'use strict';

var crypto = require('crypto');
var http = require('http');
var privateIPv4 = require('./tv-discovery').privateIPv4;
var secretPattern = /^[a-f0-9]{64}$/;
var noncePattern = /^[a-f0-9]{32}$/;
var idPattern = /^[a-f0-9-]{36}$/;
var toBuffer = Buffer.from || function (value, encoding) { return new Buffer(value, encoding); };

function deviceId(secret) {
  return crypto.createHash('sha256').update(secret, 'hex').digest('hex').slice(0, 32);
}

function proofFor(secret, direction, pcId, nonce, challenge) {
  return crypto.createHmac('sha256', toBuffer(secret, 'hex'))
    .update(['cinevault-tv-reconnect-v1', direction, pcId, nonce, challenge].join('\n'))
    .digest('hex');
}

function confirmProof(a, b) {
  if (!secretPattern.test(a || '') || !secretPattern.test(b || '')) return false;
  if (crypto.timingSafeEqual) return crypto.timingSafeEqual(toBuffer(a, 'hex'), toBuffer(b, 'hex'));
  var changed = 0;
  for (var index = 0; index < a.length; index++) changed |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return changed === 0;
}

function requestTicket(address, port, pcId, secret) {
  return new Promise(function (resolve) {
    if (!privateIPv4(address) || !idPattern.test(pcId || '') || !secretPattern.test(secret || '')) {
      resolve(null);
      return;
    }
    var nonce = crypto.randomBytes(16).toString('hex');
    var request = http.request({
      hostname: address, port: port, agent: false, path: '/tv/reconnect', method: 'POST',
      headers: { 'X-CineVault-Device': deviceId(secret), 'X-CineVault-Nonce': nonce }
    }, function (response) {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(null);
        return;
      }
      var answer = '';
      response.setEncoding('utf8');
      response.on('data', function (chunk) {
        answer += chunk;
        if (answer.length > 512) { request.destroy(); resolve(null); }
      });
      response.on('error', function () { resolve(null); });
      response.on('end', function () {
        try {
          var reply = JSON.parse(answer);
          if (reply.id === pcId && noncePattern.test(reply.challenge || '') &&
              confirmProof(reply.proof, proofFor(secret, 'server', pcId, nonce, reply.challenge))) {
            resolve(proofFor(secret, 'ticket', pcId, nonce, reply.challenge));
            return;
          }
        } catch (_error) {}
        resolve(null);
      });
    });
    var deadline = setTimeout(function () { request.destroy(); resolve(null); }, 1100);
    request.on('error', function () { resolve(null); });
    request.on('close', function () { clearTimeout(deadline); resolve(null); });
    request.end();
  });
}

module.exports = { deviceId: deviceId, proofFor: proofFor, requestTicket: requestTicket,
  secretPattern: secretPattern, noncePattern: noncePattern };
