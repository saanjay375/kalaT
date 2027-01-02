import assert from 'node:assert/strict'
import test from 'node:test'
import {inspect} from 'node:util'
import {checkShareValue} from '../checks/share.mjs'

test('failed share checks keep both values out of diagnostics', () => {
  const expected = 'https://example.org/in?max=private-budget'
  const actual = expected + '&receipt=private-reference'
  for (const [value,wanted] of [[actual,expected],[[actual],[expected]],[actual,null],[[expected,expected],[expected]]]) {
    assert.throws(()=>checkShareValue(value,wanted),error=>{
      assert.equal(error.message,'Unexpected share value')
      assert.doesNotMatch(inspect(error,{showHidden:true}),/private-budget|private-reference/)
      return true
    })
  }
  checkShareValue([expected],[expected])
  checkShareValue(null,null)
})
