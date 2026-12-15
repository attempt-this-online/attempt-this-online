// Private runner; only the private Ruby filesystem pack contains the original extension.
'use strict';
importScripts('./ruby.js');

// The classic Ruby host's argv builder is shared with the one-shot receiver. Add
// preloads at argv construction, not in the request: /ATO/options must contain
// only what the caller supplied, just as in the original J-uby shell runner.
const buildRubyArgv = argv;
argv = request => {
  if (request.language !== 'j_uby') throw new Error('Unsupported J-uby runtime language');
  const [chdir, ...tail] = buildRubyArgv({ ...request, language: 'ruby' });
  return [chdir, '-r', '/opt/J-uby/fixnum.rb', '-r', '/opt/J-uby/func.rb', ...tail];
};
