// Testphase: Prüfsummen gültiger Freischaltcodes (SHA-256 von „tonttu-test:“ + Code ohne Bindestriche).
// Ohne Zusatz = Vollversion; mit „:14“ dahinter = Testcode, läuft 14 Tage ab der Eingabe auf dem Gerät.
// Die Codes selbst stehen hier bewusst nicht, das Repo ist öffentlich. Neue Codes: node tools/codes/make-test-codes.mjs 10 (Testcodes, 14 Tage) oder … 10 --voll
// Einen Code sperren: seine Zeile löschen. Liste leer = keine Codeeingabe (bzw. Prüfung über den Dienst-Server, siehe proxy/README.md).
const TONTTU_TEST_CODES = [
  'cc068c215b66ba83bfe0354b5aa5e7fcc418906ab73ec06d1dac240e6f665c30:14', // 2026-12-18, Testcode 14 Tage
  '7a0f0d72d5488ac16ff1697f253daef565a91957159cd60ad12d9c630018ea77:14', // 2026-12-18, Testcode 14 Tage
  '00f041bfc3c40cedf5344f400345877b2866d923f6d090284e268b54fedee88f:14', // 2026-12-18, Testcode 14 Tage
  'b7c3de482f87bcf7f23816a9991d74641cc1712e3c7160a389400c2a1e0e9d9e:14', // 2026-12-18, Testcode 14 Tage
  '23956e2fda46bc77303e0ed0ddc397b54fd1616304345e1a2b5656360cb42761:14', // 2026-12-18, Testcode 14 Tage
  '5dc153486a37bf12e67341aef9346f2ac076f639d52894dcbb1cb40453bf4568:14', // 2026-12-18, Testcode 14 Tage
  '08c0e1d142d331724138560914b697e470c5c78cb4789611b28c7df15e10d3a0:14', // 2026-12-18, Testcode 14 Tage
  '573f26ee879c3e61c5950bdaee79a5cf6412ecf9b419362ab11812c89a1578c6:14', // 2026-12-18, Testcode 14 Tage
  '313e18d8a954688ccca789fcc7e8f3d6eb0b7aaea276496008fff2f325a35ed6:14', // 2026-12-18, Testcode 14 Tage
  '1bd4c3150e0ec77a2012531f54e37d2370bac94328b80bc8b391544618f883b7:14', // 2026-12-18, Testcode 14 Tage
  'e13d44eb965e7542ed35ba9975818deca24bebb6a7df47801762e092f37b75c3:14', // 2026-12-18, Testcode 14 Tage
  'a74bd1200d6fa5781224be0a3ab155d1e3321e2fa963601cdce771c016e58c4c:14', // 2026-12-18, Testcode 14 Tage
  'd53d4da81078562bae0e7a1bd605c15d26dcf33bef7e73997b3d8ac454985411:14', // 2026-12-18, Testcode 14 Tage
  '16402935304c88aff7caa84e3b8727141267917121a35a89fb5891599023155a:14', // 2026-12-18, Testcode 14 Tage
  '8da3efa51293b56ef419a0cdd63d416d6a5fb332514a32595c75c2181e710290:14', // 2026-12-18, Testcode 14 Tage
  '2b5947838fe68f6b17c1a93843e20b2c2b5c713cd75cc4dc41576512a992ad6c:14', // 2026-12-18, Testcode 14 Tage
  'f74452844bce45a72cf05e9d691922777b7321172667684a6b4a8033e177bcba:14', // 2026-12-18, Testcode 14 Tage
  '561dcda0732f0499dad5fdcac8ececd2f20ff6b62249f3ef6649fa56a4adefd6:14', // 2026-12-18, Testcode 14 Tage
  '1d3521f8a273bb3512e87d518cd6851f9a559264d0a428d8a7b574636b9fe2b9:14', // 2026-12-18, Testcode 14 Tage
  '2b32001bde1e5fa2adcdb718f33e71f832d62de3ef6de782afa412bdcc1b92bc:14', // 2026-12-18, Testcode 14 Tage
  '4cfbd0a6d5020c3ba3d70e0a14554523366167173cb1e6821c5d49b855a23030:14', // 2026-12-18, Testcode 14 Tage
  '885c60d540f227aedf6cd556602254d19b99545cf5d57e51e84ef79c336fd2ea:14', // 2026-12-18, Testcode 14 Tage
  'e5c8e0b44d39482c06e1efc09c8f09da2eff5ab556397788eee6ce3f292b78f1:14', // 2026-12-18, Testcode 14 Tage
  '8eca8e7f9ec4e6e1f0a7a15d32d15772a35c4d3649ae0510b09dcc3e18f579f0:14', // 2026-12-18, Testcode 14 Tage
  'fcef47daf2a7293fdc137d92de92d999a104abe6c5854096caa1c1964b29decb:14', // 2026-12-18, Testcode 14 Tage
  '8d5892ef056157c84f5e651504c70812a1be8d66702e154de467b209bcff8aea:14', // 2026-12-18, Testcode 14 Tage
  'f252f3941d944949629021bdb3a2478c6612069169668f1d592a1e6bf0b83026:14', // 2026-12-18, Testcode 14 Tage
  '365ab4cdecec01bf6cd1e55a3b60fa2c2daaad32af1bfa1dae34ef5d376a1dfc:14', // 2026-12-18, Testcode 14 Tage
  '90ba9afcb8aceff4035e3f49589278973d055f4451d6e04fca04775aa87de510:14', // 2026-12-18, Testcode 14 Tage
  '748b1cb65012ee6383b4688f925733764a98632b76405b01bea19b2212b0787b:14', // 2026-12-18, Testcode 14 Tage
];
